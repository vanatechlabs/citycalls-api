import { NextFunction, Response } from 'express';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { ForbiddenError, UnauthorizedError, ValidationError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { addAdjustment, failPayout, findMoneyRecord, holdMoney, rejectVendorInvoice, releaseMoney, retryPayout, startPayout } from '../vendors/vendorFinance.service';
import { isVendorSide, payoutScope } from './payoutAccess';
import { readProof, saveProof } from './paymentProof';
import { exportPayouts } from './payoutExport';
import { checkPayouts } from './payoutReconciliation';
import { listPayouts, payoutDetail, PayoutFilters, PayoutRights, payoutSummary } from './payouts.service';
import { vendorStatement } from './payoutStatement';

const rightsOf = (req: ScopedRequest): PayoutRights => ({
  approve: !!req.user && !!payoutScope(req.user, req.menuAccess, 'approvePayout'),
  pay: !!req.user && !!payoutScope(req.user, req.menuAccess, 'markPayoutPaid'),
});

type Answer = { data: unknown; message: string; meta?: unknown; status?: number };

/** Signed-in user in, JSON answer out. */
const handler = (run: (req: ScopedRequest, user: AccessTokenPayload) => Promise<Answer>) => async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { data, message, meta, status } = await run(req, req.user);
    sendSuccess(res, data, message, meta as never, status);
  } catch (err) {
    next(err);
  }
};

export const listPayoutsHandler = handler(async (req) => {
  const { page, limit, ...filters } = req.query as unknown as PayoutFilters & { page: number; limit: number };
  const { items, meta } = await listPayouts(filters, page, limit);
  return { data: items, message: 'Payouts fetched', meta };
});

export const payoutSummaryHandler = handler(async (req) => ({ data: { ...await payoutSummary(req.query as PayoutFilters), can: rightsOf(req) }, message: 'Payout summary fetched' }));

export const reconciliationHandler = handler(async () => ({ data: await checkPayouts(), message: 'Check finished' }));

export const payoutDetailHandler = handler(async (req, user) => ({ data: await payoutDetail(paramAsString(req.params.id), user, rightsOf(req)), message: 'Payout fetched' }));

/** Vendors read their own statement; the office picks the vendor. */
export const statementHandler = handler(async (req, user) => {
  const { vendorId, from, to } = req.query as unknown as { vendorId?: string; from: string; to: string };
  const own = isVendorSide(user) || req.scope === 'VENDOR';
  if (own && (!user.vendorId || (vendorId && vendorId !== user.vendorId))) throw new ForbiddenError('You can only see your own statement');
  const target = own ? user.vendorId : vendorId;
  if (!target) throw new ValidationError([{ field: 'vendorId', code: 'REQUIRED_FIELD_MISSING', message: 'Choose a vendor' }]);
  const end = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86_400_000);
  return { data: await vendorStatement(target, new Date(`${from}T00:00:00+05:30`), end), message: 'Statement fetched' };
});

export async function exportPayoutsHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { accounts, ...filters } = req.query as unknown as PayoutFilters & { accounts: 'masked' | 'full' };
    const full = accounts === 'full';
    if (full && !rightsOf(req).pay) throw new ForbiddenError('Only people who record vendor payments can download full account numbers');
    const file = await exportPayouts(filters, full);
    // Written before the file leaves, so no download goes unrecorded.
    await logActivity({ entityType: 'VENDOR_PAYOUT_EXPORT', entityId: req.user.sub, user: req.user, action: 'EXPORTED', module: 'vendors', newValue: { rows: file.rows, fullAccountNumbers: full, filters } });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.body);
  } catch (err) {
    next(err);
  }
}

export const saveProofHandler = handler(async (req, user) => ({ data: await saveProof(paramAsString(req.params.id), (req as { file?: { buffer: Buffer } }).file?.buffer, user), message: 'Payment proof uploaded', status: 201 }));

export async function readProofHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const file = await readProof(paramAsString(req.params.id), req.user);
    res.set({ 'Content-Type': file.mimeType, 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.send(file.body);
  } catch (err) {
    next(err);
  }
}

interface AdjustmentBody { type: 'BONUS' | 'DEDUCTION' | 'CORRECTION'; amount: number; reason: string; idempotencyKey: string }

const entryFor = (body: AdjustmentBody, user: AccessTokenPayload) => ({
  type: body.type, amount: body.type === 'DEDUCTION' ? -body.amount : body.amount, reason: body.reason, sourceKey: `manual:${body.idempotencyKey}`, approvedBy: user.sub,
});

export const addAdjustmentHandler = handler(async (req, user) => {
  const id = paramAsString(req.params.id);
  const body = req.body as AdjustmentBody & { onNextPayout: boolean };
  const found = await findMoneyRecord(id);
  const { entry } = await addAdjustment({ ...entryFor(body, user), vendorId: found.doc.vendorId.toString(), targetId: id, whenLocked: body.onNextPayout ? 'NEXT_PAYOUT' : 'REFUSE' }, user);
  // The entry made for a reopened job waits for exactly this decision.
  const notice = found.record === 'INVOICE' && found.doc.adjustment?.type === 'REOPEN' ? found.doc : null;
  if (notice?.hold) await releaseMoney(id, `${entry.number} added`, user);
  const waits = !entry.payoutId && !entry.adjustment?.attachedToInvoiceId;
  return { data: { id: String(entry._id), number: entry.number, amount: entry.amount, onNextPayout: waits }, message: waits ? 'Saved. It goes on this vendor’s next payout.' : 'Adjustment added', status: 201 };
});

export const vendorAdjustmentHandler = handler(async (req, user) => {
  const body = req.body as AdjustmentBody & { vendorId: string };
  const { entry } = await addAdjustment({ ...entryFor(body, user), vendorId: body.vendorId, whenLocked: 'NEXT_PAYOUT' }, user);
  return { data: { id: String(entry._id), number: entry.number, amount: entry.amount, onNextPayout: true }, message: 'Saved. It goes on this vendor’s next payout.', status: 201 };
});

const step = (message: string, run: (id: string, body: { reason: string; note?: string }, user: AccessTokenPayload) => Promise<unknown>) =>
  handler(async (req, user) => {
    const id = paramAsString(req.params.id);
    await run(id, (req.body ?? {}) as { reason: string; note?: string }, user);
    return { data: await payoutDetail(id, user, rightsOf(req)), message };
  });

export const holdHandler = step('Put on hold', (id, { reason }, user) => holdMoney(id, reason, user));
export const releaseHandler = step('Hold taken off', (id, { note }, user) => releaseMoney(id, note, user));
export const rejectHandler = step('Rejected', (id, { reason }, user) => rejectVendorInvoice(id, reason, user));
export const processingHandler = step('Marked as sent to the bank', (id, _body, user) => startPayout(id, user));
export const failHandler = step('Marked as failed', (id, { reason }, user) => failPayout(id, reason, user));
export const retryHandler = step('Ready to pay again', (id, _body, user) => retryPayout(id, user));
