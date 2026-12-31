import mongoose, { ClientSession, FilterQuery, Types } from 'mongoose';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { InvoiceModel } from '../finance/invoices.model';
import { AdjustmentType, IVendorInvoice, IVendorPayout, MoneyHold, VendorInvoiceLine, VendorInvoiceModel, VendorPayoutModel } from './vendorFinance.model';
import { VendorModel } from './vendors.model';
import { AppError, NotFoundError, ConflictError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { getNextNumber } from '../../lib/numbering';
import { logActivity } from '../../lib/auditLog';
import { AccessTokenPayload } from '../../lib/jwt';
import { trigger } from '../../lib/notifications';
import { indiaDayRange } from '../../lib/indiaDate';
import { UserModel } from '../users/users.model';
import { FileModel } from '../files/files.model';
import { ActivityLogModel } from '../audit/activityLog.model';
import { PaymentReceiptModel } from '../finance/paymentReceipts.model';
import { isFreeRepeatVisit } from '../finance/freeVisit';
import { businessCategoriesOfServices } from '../skills/businessCategory';
import { roundMoney, rupeeText, sameMoney, sumMoney } from '../payouts/money';
import { deductEarlierRefunds, holdReopenedInvoice, holdRecentReopens } from '../payouts/payoutReversals';

// The only place vendor money is written. A vendor invoice says what we owe
// for paid jobs (or one signed adjustment); a payout groups approved invoices
// into one bank payment. The /payouts workspace reads these two and calls the
// functions below, it keeps no figures of its own.

/** Tell the vendor owner (and their managers) about money movements. Never blocks the money flow. */
async function notifyVendorOwners(vendorId: string, triggerKey: string, variables: Record<string, string>) {
  try {
    const owners = await UserModel.find({ vendorId, role: { $in: ['VENDOR_OWNER', 'VENDOR_MANAGER'] }, status: 'ACTIVE' }).select('_id').lean();
    for (const o of owners) await trigger(triggerKey, { recipient: { userId: o._id.toString() }, variables });
  } catch (error) {
    console.error(`[vendorFinance] ${triggerKey} notify failed`, error);
  }
}

const isDuplicateKey = (error: unknown) => (error as { code?: number }).code === 11000;

/** Runs `work` in a transaction, so two people acting at once can't both win. */
export async function inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => { result = await work(session); });
    return result;
  } finally {
    await session.endSession();
  }
}

interface CreateVendorInvoiceInput {
  vendorId: string;
  serviceRequestIds: string[];
  grossAmount: number;
  periodStart?: Date;
  periodEnd?: Date;
  autoCreated?: boolean;
}

/** A job can be settled with its vendor once the customer has paid. */
export const SETTLEABLE_JOB_STATUSES = ['PAID', 'FOLLOW_UP_PENDING', 'HAPPY_CALL_PENDING', 'CLOSED'];
const VENDOR_STAFF_ROLES = ['VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN'];

// Commission computed from the vendor's own configured commissionModel
// (FIXED rate or SERVICE_WISE table). Commission is a vendor-only concept:
// our own employees are salaried and never appear in vendor settlements.
export async function createVendorInvoice(input: CreateVendorInvoiceInput, actor: AccessTokenPayload) {
  const vendor = await VendorModel.findById(input.vendorId);
  if (!vendor) throw new NotFoundError('Vendor not found');


  const ids = [...new Set(input.serviceRequestIds)];
  if (!ids.length || ids.length !== input.serviceRequestIds.length) throw new ConflictError('Select distinct completed jobs', 'INVALID_JOBS');
  const jobs = await ServiceRequestModel.find({ _id: { $in: ids }, assigneeType: 'VENDOR', assigneeId: input.vendorId, status: { $in: SETTLEABLE_JOB_STATUSES } }).lean();
  if (jobs.length !== ids.length) throw new ConflictError('All jobs must be paid and assigned to this vendor', 'INVALID_JOBS');
  const freeVisit = jobs.find(isFreeRepeatVisit);
  if (freeVisit) throw new ConflictError(`${freeVisit.number} is a free repeat visit, so there is nothing to pay the vendor for it`, 'NO_CHARGE_JOB');
  if (await VendorInvoiceModel.exists({ serviceRequestIds: { $in: ids } })) throw new ConflictError('A selected job is already invoiced', 'JOBS_ALREADY_INVOICED');
  const bills = await InvoiceModel.find({ serviceRequestId: { $in: ids }, status: 'PAID' }).lean();
  if (!ids.every(id => bills.some(bill => bill.serviceRequestId?.toString() === id))) throw new ConflictError('Every job needs a paid invoice', 'PAID_INVOICE_REQUIRED');
  const commissionRate = vendor.commissionRate ?? 0;
  if (commissionRate < 0 || commissionRate > 100) throw new ConflictError('Invalid commission rate', 'INVALID_COMMISSION');
  const serviceRates = new Map(vendor.serviceCommissionRates.map(row => [row.serviceId.toString(), row.rate]));

  // Cash the vendor's own people collected stays with them: take it off.
  const vendorStaff = await UserModel.find({ vendorId: input.vendorId, role: { $in: VENDOR_STAFF_ROLES } }).select('_id').lean();
  const cashReceipts = vendorStaff.length ? await PaymentReceiptModel.find({
    invoiceId: { $in: bills.map(bill => bill._id) }, method: 'CASH', collectedBy: { $in: vendorStaff.map(u => u._id) },
  }).select('amount invoiceId').lean() : [];
  const categories = await businessCategoriesOfServices(jobs.map(job => job.serviceId));

  const lines: VendorInvoiceLine[] = bills.map((bill) => {
    const job = jobs.find(item => item._id.toString() === bill.serviceRequestId?.toString())!;
    const rate = vendor.commissionModel === 'SERVICE_WISE' ? serviceRates.get(job.serviceId.toString()) : commissionRate;
    if (rate === undefined) throw new ConflictError('Set a commission rate for every service included in this settlement', 'MISSING_SERVICE_COMMISSION');
    const jobAmount = roundMoney(bill.total);
    const commissionAmount = roundMoney(jobAmount * rate / 100);
    const cashKept = sumMoney(cashReceipts.filter(r => r.invoiceId.toString() === bill._id.toString()).map(r => r.amount));
    const tax = bill.taxBreakup;
    return {
      serviceRequestId: job._id, invoiceId: bill._id as Types.ObjectId, jobAmount,
      taxes: sumMoney([tax?.cgst ?? 0, tax?.sgst ?? 0, tax?.igst ?? 0]),
      commissionRate: rate, commissionAmount, cashKept, net: roundMoney(jobAmount - commissionAmount - cashKept),
      businessCategory: categories.get(job.serviceId.toString()),
    };
  });
  const grossAmount = sumMoney(lines.map(line => line.jobAmount));
  if (grossAmount <= 0) throw new ConflictError('The customer was not charged for this work, so there is nothing to pay the vendor', 'NOTHING_CHARGED');
  const commissionAmount = sumMoney(lines.map(line => line.commissionAmount));
  const cashKept = sumMoney(lines.map(line => line.cashKept));
  const netPayable = sumMoney(lines.map(line => line.net));

  const number = await getNextNumber('VENDOR_INVOICE');
  let invoice: InstanceType<typeof VendorInvoiceModel>;
  try {
    invoice = await VendorInvoiceModel.create({
      number,
      vendorId: input.vendorId,
      serviceRequestIds: input.serviceRequestIds,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      amount: netPayable,
      commissionBreakup: { grossAmount, commissionRate: Math.round(commissionAmount / grossAmount * 10000) / 100, commissionAmount, cashKept, netPayable },
      lines,
      businessCategories: [...new Set(lines.map(line => line.businessCategory).filter((key): key is string => !!key))],
      ...(input.autoCreated ? { autoCreated: true } : {}),
    });
  } catch (error) {
    // Two settlements for one job at the same moment: the database lets one through.
    if (isDuplicateKey(error)) throw new ConflictError('A selected job is already invoiced', 'JOBS_ALREADY_INVOICED');
    throw error;
  }

  await logActivity({
    entityType: 'VENDOR_INVOICE',
    entityId: invoice._id.toString(),
    user: actor,
    action: 'CREATED',
    module: 'vendors',
    newValue: { vendorId: input.vendorId, netPayable },
  });
  // Money already given back to the customer comes off as its own entry.
  await deductEarlierRefunds(invoice, actor).catch((error) => console.error(`[vendorFinance] refunds on ${invoice.number} not deducted, see reconciliation`, error));

  return invoice;
}

// What our office notes for itself never travels to the vendor's phone.
const HIDDEN_FROM_VENDOR = {
  invoice: '-approvedBy -hold.by -hold.reason -hold.source -rejection.by -heldForJobs -adjustment.sourceKey',
  payout: '-paidBy -sameApprover -evidenceFileId -note -hold.by -hold.reason -hold.source -failure.by',
};

interface ListVendorFinanceParams { page: number; limit: number; vendorId?: string | null; status?: string; forVendor?: boolean }

export async function listVendorInvoices(params: ListVendorFinanceParams) {
  const filter: Record<string, unknown> = {};
  if (params.vendorId !== undefined) filter.vendorId = params.vendorId;
  if (params.status) filter.status = params.status;
  // A reopened job waiting for our decision is not money yet.
  if (params.forVendor) filter.$nor = [{ 'adjustment.type': 'REOPEN', hold: { $ne: null } }];

  const skip = (params.page - 1) * params.limit;
  const query = VendorInvoiceModel.find(filter).skip(skip).limit(params.limit).sort({ createdAt: -1 });
  if (params.forVendor) query.select(HIDDEN_FROM_VENDOR.invoice);
  const [items, total] = await Promise.all([query, VendorInvoiceModel.countDocuments(filter)]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

// ─── Approving ──────────────────────────────────────────────────────────────

const ON_HOLD = (hold: MoneyHold) => new ConflictError(`This is on hold: ${hold.reason.replace(/[.\s]+$/, '')}. Release it first.`, 'ON_HOLD');

export async function approveVendorInvoice(id: string, actor: AccessTokenPayload) {
  const invoice = await VendorInvoiceModel.findById(id);
  if (!invoice) throw new NotFoundError('Vendor invoice not found');
  if (invoice.status === 'APPROVED') return invoice;
  if (invoice.status !== 'PENDING') throw new ConflictError('Only pending invoices can be approved', 'INVALID_INVOICE_STATUS');
  const hold = invoice.hold ?? await holdReopenedInvoice(invoice, actor);
  if (hold) throw ON_HOLD(hold);
  const approved = await VendorInvoiceModel.findOneAndUpdate(
    { _id: id, status: 'PENDING', hold: null },
    { $set: { status: 'APPROVED', approvedBy: actor.sub, approvedAt: new Date() }, $unset: { rejection: 1 } },
    { new: true },
  );
  if (!approved) throw new ConflictError('Invoice state changed; refresh before approving', 'INVOICE_STATE_CHANGED');
  await logActivity({ entityType: 'VENDOR_INVOICE', entityId: id, user: actor, action: 'APPROVED', module: 'vendors', newValue: { amount: approved.amount } });
  await notifyVendorOwners(approved.vendorId.toString(), 'VENDOR_INVOICE_APPROVED', { number: approved.number, amount: rupeeText(approved.amount) });
  return approved;
}

/** What the vendor gets for these invoices, adjustments that travel with them included. */
export async function netOfInvoices(ids: Types.ObjectId[], session?: ClientSession): Promise<number> {
  const rows = await VendorInvoiceModel.find({
    $or: [{ _id: { $in: ids } }, { 'adjustment.attachedToInvoiceId': { $in: ids }, payoutId: null, status: { $ne: 'DISPUTED' } }],
  }).select('amount').session(session ?? null).lean();
  return sumMoney(rows.map(row => row.amount));
}

interface CreatePayoutInput {
  vendorId: string;
  vendorInvoiceIds: string[];
}

/**
 * Approves each pending invoice on its own; one bad invoice never blocks the
 * rest. `expectedTotal` is the total the person confirmed: when the money has
 * changed since they looked, nothing is approved.
 */
export async function bulkApproveVendorInvoices(ids: string[], actor: AccessTokenPayload, expectedTotal?: number) {
  const unique = [...new Set(ids)];
  if (expectedTotal !== undefined) {
    const open = await VendorInvoiceModel.find({ _id: { $in: unique }, status: 'PENDING', hold: null }).select('_id').lean();
    const total = await netOfInvoices(open.map(row => row._id as Types.ObjectId));
    if (!sameMoney(total, expectedTotal)) throw new ConflictError(`The total is now ${rupeeText(total)}, not ${rupeeText(expectedTotal)}. Check the list again before approving.`, 'TOTAL_CHANGED');
  }
  const approved: string[] = [];
  const failed: { id: string; reason: string }[] = [];
  for (const id of unique) {
    try {
      await approveVendorInvoice(id, actor);
      approved.push(id);
    } catch (err) {
      failed.push({ id, reason: err instanceof Error ? err.message : 'Could not approve' });
    }
  }
  return { approved, failed };
}

/** Adjustments that belong in this payout: those attached to its invoices, and any waiting for the vendor's next one. */
async function adjustmentsToInclude(vendorId: string, ids: Types.ObjectId[], session: ClientSession): Promise<Types.ObjectId[]> {
  const included = [...ids];
  for (;;) {
    const more = await VendorInvoiceModel.find({
      vendorId, kind: 'ADJUSTMENT', status: 'APPROVED', payoutId: null, hold: null, _id: { $nin: included },
      $or: [{ 'adjustment.attachedToInvoiceId': null }, { 'adjustment.attachedToInvoiceId': { $in: included } }],
    }).select('_id').session(session).lean();
    if (!more.length) return included.slice(ids.length);
    included.push(...more.map(row => row._id as Types.ObjectId));
  }
}

export async function createVendorPayout(input: CreatePayoutInput, actor: AccessTokenPayload) {
  const ids = [...new Set(input.vendorInvoiceIds)];
  const notReady = () => new ConflictError('Select distinct approved invoices belonging to this vendor', 'INVALID_PAYOUT_INVOICES');
  if (!ids.length) throw new NotFoundError('No matching approved vendor invoices found');
  if (ids.length !== input.vendorInvoiceIds.length) throw notReady();
  for (const invoice of await VendorInvoiceModel.find({ _id: { $in: ids }, vendorId: input.vendorId, status: 'APPROVED', hold: null })) {
    const hold = await holdReopenedInvoice(invoice, actor);
    if (hold) throw ON_HOLD(hold);
  }

  let number: string | undefined;
  let payout: InstanceType<typeof VendorPayoutModel>;
  try {
    payout = await inTransaction(async (session) => {
      const invoices = await VendorInvoiceModel.find({ _id: { $in: ids }, vendorId: input.vendorId, status: 'APPROVED' }).session(session).lean();
      if (invoices.length !== ids.length) throw notReady();
      if (await VendorPayoutModel.exists({ vendorInvoiceIds: { $in: ids } }).session(session)) throw new ConflictError('An invoice is already allocated to a payout', 'PAYOUT_EXISTS');
      const held = invoices.find(invoice => invoice.hold);
      if (held?.hold) throw ON_HOLD(held.hold);
      // An adjustment goes out with its invoice, never ahead of it.
      const chosen = invoices.filter(invoice => !invoice.adjustment?.attachedToInvoiceId || ids.includes(invoice.adjustment.attachedToInvoiceId.toString())).map(invoice => invoice._id as Types.ObjectId);
      if (!chosen.length) throw new ConflictError('Approve the invoice this adjustment belongs to first; they are paid together', 'INVALID_PAYOUT_INVOICES');
      const all = [...chosen, ...await adjustmentsToInclude(input.vendorId, chosen, session)];
      const rows = await VendorInvoiceModel.find({ _id: { $in: all } }).select('amount businessCategories').session(session).lean();

      number ??= await getNextNumber('VENDOR_PAYOUT');
      const [created] = await VendorPayoutModel.create([{
        number,
        vendorId: input.vendorId,
        vendorInvoiceIds: all,
        amount: sumMoney(rows.map(row => row.amount)),
        businessCategories: [...new Set(rows.flatMap(row => row.businessCategories ?? []))],
      }], { session });
      const claimed = await VendorInvoiceModel.updateMany({ _id: { $in: all }, status: 'APPROVED', hold: null, payoutId: null }, { $set: { payoutId: created._id } }, { session });
      if (claimed.matchedCount !== all.length) throw new ConflictError('An invoice changed while the payout was being made. Refresh and try again.', 'INVOICE_STATE_CHANGED');
      return created;
    });
  } catch (error) {
    // A double click, or two people at once: the first payout stands.
    if (isDuplicateKey(error)) throw new ConflictError('An invoice is already allocated to a payout', 'PAYOUT_EXISTS');
    throw error;
  }

  await logActivity({
    entityType: 'VENDOR_PAYOUT',
    entityId: payout._id.toString(),
    user: actor,
    action: 'CREATED',
    module: 'vendors',
    newValue: { vendorId: input.vendorId, amount: payout.amount },
  });

  return payout;
}

// ─── Paying ─────────────────────────────────────────────────────────────────

/** Everyone who approved something in this payout, or changed its amount by hand. */
export async function approversOfPayout(payout: Pick<IVendorPayout, 'vendorInvoiceIds'>, session?: ClientSession): Promise<Set<string>> {
  const invoices = await VendorInvoiceModel.find({ _id: { $in: payout.vendorInvoiceIds } }).select('approvedBy kind').session(session ?? null).lean();
  const people = new Set(invoices.flatMap(invoice => (invoice.approvedBy ? [invoice.approvedBy.toString()] : [])));
  // Approved before the approver was saved on the invoice: the audit log knows.
  const unknown = invoices.filter(invoice => !invoice.approvedBy && invoice.kind !== 'ADJUSTMENT').map(invoice => invoice._id);
  if (unknown.length) {
    const logs = await ActivityLogModel.find({ entityType: 'VENDOR_INVOICE', entityId: { $in: unknown }, action: 'APPROVED' }).select('userId').session(session ?? null).lean();
    for (const log of logs) if (log.userId) people.add(log.userId.toString());
  }
  return people;
}

export interface PaymentDetails {
  /** When the money left the bank. Missing (older screens) = today. */
  paidAt?: Date;
  evidenceFileId?: string;
  note?: string;
  /** The amount the person was looking at. */
  expectedAmount?: number;
}

export const cleanReference = (reference: string) => reference.replace(/\s+/g, ' ').trim();

/**
 * Writes down a payment the office has already made in its bank. It moves no
 * money. Whoever approved the payout can't also record it as paid, except a
 * Super Admin, and then the record says so.
 */
export async function markPayoutPaid(id: string, referenceInput: string, actor: AccessTokenPayload, details: PaymentDetails = {}) {
  const reference = cleanReference(referenceInput);
  if (!reference) throw new ConflictError('A payout reference is required', 'REFERENCE_REQUIRED');
  const paidAt = details.paidAt ?? new Date();
  if (paidAt >= indiaDayRange(new Date()).end) throw new ConflictError('The payment date can’t be in the future', 'DATE_IN_FUTURE');
  if (details.evidenceFileId && !await FileModel.exists({ _id: details.evidenceFileId, entityType: 'VENDOR_PAYOUT', entityId: id, deletedAt: null })) throw new ConflictError('The payment proof was not found. Upload it again.', 'EVIDENCE_NOT_FOUND');

  // A job may have been reopened since the payout was made: that puts it on hold.
  const open = await VendorPayoutModel.findOne({ _id: id, status: { $in: ['PENDING', 'PROCESSING'] } }).select('vendorInvoiceIds').lean();
  for (const invoice of open ? await VendorInvoiceModel.find({ _id: { $in: open.vendorInvoiceIds } }) : []) await holdReopenedInvoice(invoice, actor);

  const { payout, justPaid } = await inTransaction(async (session) => {
    const live = await VendorPayoutModel.findById(id).session(session);
    if (!live) throw new NotFoundError('Vendor payout not found');
    if (live.status === 'PAID') {
      if (cleanReference(live.reference ?? '') !== reference) throw new ConflictError('This payout was already paid with another reference', 'PAYOUT_ALREADY_PAID');
      return { payout: live, justPaid: false };
    }
    if (live.hold) throw ON_HOLD(live.hold);
    if (!['PENDING', 'PROCESSING'].includes(live.status)) throw new ConflictError('Payout is not payable', 'INVALID_PAYOUT_STATUS');
    const invoices = await VendorInvoiceModel.find({ _id: { $in: live.vendorInvoiceIds }, vendorId: live.vendorId, status: 'APPROVED' }).select('amount').session(session).lean();
    if (invoices.length !== live.vendorInvoiceIds.length) throw new ConflictError('All payout invoices must still be approved', 'INVALID_PAYOUT_INVOICES');
    const owed = sumMoney(invoices.map(invoice => invoice.amount));
    if (!sameMoney(owed, live.amount)) throw new ConflictError(`This payout says ${rupeeText(live.amount)} but its invoices add up to ${rupeeText(owed)}. See Check for problems before paying.`, 'AMOUNT_MISMATCH');
    if (details.expectedAmount !== undefined && !sameMoney(details.expectedAmount, live.amount)) throw new ConflictError(`The amount is now ${rupeeText(live.amount)}. Check it again before recording the payment.`, 'AMOUNT_CHANGED');

    const sameApprover = (await approversOfPayout(live, session)).has(actor.sub);
    if (sameApprover && actor.role !== 'SUPER_ADMIN') {
      const message = 'You approved this payout, so someone else has to record the payment';
      throw new AppError(403, message, [{ field: 'general', code: 'APPROVER_CANNOT_PAY', message }]);
    }

    live.status = 'PAID'; live.paidAt = paidAt; live.reference = reference; live.paidBy = new Types.ObjectId(actor.sub);
    if (sameApprover) live.sameApprover = true;
    if (details.evidenceFileId) live.evidenceFileId = new Types.ObjectId(details.evidenceFileId);
    if (details.note?.trim()) live.note = details.note.trim();
    await live.save({ session });
    await VendorInvoiceModel.updateMany({ _id: { $in: live.vendorInvoiceIds }, vendorId: live.vendorId, status: 'APPROVED' }, { $set: { status: 'PAID' } }, { session });
    return { payout: live, justPaid: true };
  });

  if (justPaid) {
    await logActivity({
      entityType: 'VENDOR_PAYOUT', entityId: id, user: actor, action: 'PAID', module: 'vendors', reason: reference,
      newValue: { amount: payout.amount, paidAt, ...(payout.sameApprover ? { sameApprover: true } : {}) },
    });
    await notifyVendorOwners(payout.vendorId.toString(), 'VENDOR_PAYOUT_PAID', { number: payout.number, amount: rupeeText(payout.amount), utr: reference });
  }
  return payout;
}

const changed = () => new ConflictError('This payout changed in the meantime. Refresh and try again.', 'PAYOUT_STATE_CHANGED');

async function movePayout(id: string, filter: FilterQuery<IVendorPayout>, update: Record<string, unknown>, refuse: (payout: IVendorPayout) => Error) {
  const moved = await VendorPayoutModel.findOneAndUpdate({ _id: id, ...filter }, update, { new: true });
  if (moved) return moved;
  const live = await VendorPayoutModel.findById(id);
  if (!live) throw new NotFoundError('Vendor payout not found');
  if (live.status === 'PAID') throw LOCKED();
  if (live.hold) throw ON_HOLD(live.hold);
  throw refuse(live);
}

const LOCKED = () => new ConflictError('This payout is already paid, so it can’t be changed. Put the correction on the vendor’s next payout.', 'PAYOUT_LOCKED');

/** "The bank transfer is on its way." */
export async function startPayout(id: string, actor: AccessTokenPayload) {
  const payout = await movePayout(id, { status: 'PENDING', hold: null }, { $set: { status: 'PROCESSING' } }, () => new ConflictError('Only a payout that is ready to pay can be sent to the bank', 'INVALID_PAYOUT_STATUS'));
  await logActivity({ entityType: 'VENDOR_PAYOUT', entityId: id, user: actor, action: 'PROCESSING', module: 'vendors', newValue: { amount: payout.amount } });
  return payout;
}

export async function failPayout(id: string, reason: string, actor: AccessTokenPayload) {
  const payout = await movePayout(id, { status: { $in: ['PENDING', 'PROCESSING'] }, hold: null },
    { $set: { status: 'FAILED', failure: { at: new Date(), reason, by: actor.sub } } }, () => new ConflictError('This payout is already marked failed', 'INVALID_PAYOUT_STATUS'));
  await logActivity({ entityType: 'VENDOR_PAYOUT', entityId: id, user: actor, action: 'FAILED', module: 'vendors', reason, newValue: { amount: payout.amount } });
  return payout;
}

/** The same payout goes back to "ready to pay"; the failed try stays in its history. */
export async function retryPayout(id: string, actor: AccessTokenPayload) {
  const payout = await movePayout(id, { status: 'FAILED', hold: null }, { $set: { status: 'PENDING' } }, () => new ConflictError('Only a failed payout can be tried again', 'INVALID_PAYOUT_STATUS'));
  await logActivity({ entityType: 'VENDOR_PAYOUT', entityId: id, user: actor, action: 'RETRY', module: 'vendors', reason: payout.failure?.reason });
  return payout;
}

// ─── Hold, release, reject ──────────────────────────────────────────────────

/** The payout an invoice is in. Older invoices don't carry payoutId. */
export async function payoutOfInvoice(invoice: { _id: unknown; payoutId?: Types.ObjectId }, session?: ClientSession) {
  return VendorPayoutModel.findOne(invoice.payoutId ? { _id: invoice.payoutId } : { vendorInvoiceIds: invoice._id as Types.ObjectId }).session(session ?? null);
}

export type MoneyRecord = { record: 'INVOICE'; doc: InstanceType<typeof VendorInvoiceModel> } | { record: 'PAYOUT'; doc: InstanceType<typeof VendorPayoutModel> };

/** One id, either record: the workspace lists both together. */
export async function findMoneyRecord(id: string): Promise<MoneyRecord> {
  const payout = await VendorPayoutModel.findById(id);
  if (payout) return { record: 'PAYOUT', doc: payout };
  const invoice = await VendorInvoiceModel.findById(id);
  if (invoice) return { record: 'INVOICE', doc: invoice };
  throw new NotFoundError('Payout not found');
}

const entityTypeOf = (found: MoneyRecord) => (found.record === 'PAYOUT' ? 'VENDOR_PAYOUT' : 'VENDOR_INVOICE');

/** An invoice that is in a payout is held, released or changed through that payout. */
async function assertNotInPayout(invoice: IVendorInvoice) {
  if (invoice.status === 'PAID') throw LOCKED();
  const payout = await payoutOfInvoice(invoice);
  if (payout?.status === 'PAID') throw LOCKED();
  if (payout) throw new ConflictError(`This invoice is in payout ${payout.number}. Open that payout instead.`, 'IN_PAYOUT');
}

export async function holdMoney(id: string, reason: string, actor: AccessTokenPayload) {
  const found = await findMoneyRecord(id);
  const hold = { at: new Date(), reason, by: actor.sub, source: 'OFFICE' };
  let doc;
  if (found.record === 'PAYOUT') {
    if (found.doc.status === 'PROCESSING') throw new ConflictError('The bank transfer is already on its way. Mark it paid or failed first.', 'PAYOUT_PROCESSING');
    doc = await movePayout(id, { status: { $in: ['PENDING', 'FAILED'] }, hold: null }, { $set: { hold } }, changed);
  } else {
    await assertNotInPayout(found.doc);
    if (found.doc.hold) throw ON_HOLD(found.doc.hold);
    doc = await VendorInvoiceModel.findOneAndUpdate({ _id: id, status: { $in: ['PENDING', 'APPROVED'] }, payoutId: null, hold: null }, { $set: { hold } }, { new: true });
    if (!doc) throw changed();
  }
  await logActivity({ entityType: entityTypeOf(found), entityId: id, user: actor, action: 'HELD', module: 'vendors', reason });
  return doc;
}

/** Takes the hold off, or gives a rejected invoice another look. */
export async function releaseMoney(id: string, note: string | undefined, actor: AccessTokenPayload) {
  const found = await findMoneyRecord(id);
  const rejected = found.record === 'INVOICE' && found.doc.status === 'DISPUTED';
  if (!found.doc.hold && !rejected) throw new ConflictError('This is not on hold', 'NOT_ON_HOLD');
  const doc = found.record === 'PAYOUT'
    ? await VendorPayoutModel.findOneAndUpdate({ _id: id, hold: { $ne: null }, status: { $ne: 'PAID' } }, { $unset: { hold: 1 } }, { new: true })
    : await VendorInvoiceModel.findOneAndUpdate(
      { _id: id, status: found.doc.status },
      { ...(rejected ? { $set: { status: 'PENDING' } } : {}), $unset: { hold: 1, ...(rejected ? { rejection: 1 } : {}) } },
      { new: true },
    );
  if (!doc) throw changed();
  await logActivity({ entityType: entityTypeOf(found), entityId: id, user: actor, action: rejected ? 'REOPENED' : 'RELEASED', module: 'vendors', reason: note, oldValue: { reason: found.doc.hold?.reason ?? (found.record === 'INVOICE' ? found.doc.rejection?.reason : undefined) } });
  return doc;
}

export async function rejectVendorInvoice(id: string, reason: string, actor: AccessTokenPayload) {
  const invoice = await VendorInvoiceModel.findById(id);
  if (!invoice) throw new NotFoundError('Vendor invoice not found');
  await assertNotInPayout(invoice);
  const rejected = await VendorInvoiceModel.findOneAndUpdate(
    { _id: id, status: { $in: ['PENDING', 'APPROVED'] }, payoutId: null },
    { $set: { status: 'DISPUTED', rejection: { at: new Date(), reason, by: actor.sub } }, $unset: { hold: 1, approvedBy: 1, approvedAt: 1 } },
    { new: true },
  );
  if (!rejected) throw new ConflictError('This invoice is already rejected or has changed. Refresh and try again.', 'INVALID_INVOICE_STATUS');
  await logActivity({ entityType: 'VENDOR_INVOICE', entityId: id, user: actor, action: 'REJECTED', module: 'vendors', reason });
  return rejected;
}

// ─── Adjustments ────────────────────────────────────────────────────────────

export interface AdjustmentInput {
  vendorId: string;
  type: AdjustmentType;
  /** Signed: a deduction is negative. */
  amount: number;
  reason: string;
  /** The vendor invoice or payout it is about; none = the vendor's next payout. */
  targetId?: string;
  serviceRequestId?: Types.ObjectId;
  sourceKey?: string;
  /** When the target is already paid or on its way to the bank. */
  whenLocked: 'REFUSE' | 'NEXT_PAYOUT';
  /** Set for a person's own entry: it counts as their approval of the new amount. */
  approvedBy?: string;
  hold?: Omit<MoneyHold, 'by'>;
}

/**
 * Adds a bonus, deduction, correction or refund as an entry of its own. It
 * joins the unpaid payout or invoice it is about; once that is paid, it goes
 * on the vendor's next payout instead. The original figures stay as they were.
 */
export async function addAdjustment(input: AdjustmentInput, actor: AccessTokenPayload): Promise<{ entry: IVendorInvoice; created: boolean }> {
  const reason = input.reason.trim().slice(0, 500);
  let number: string | undefined;
  const save = () => inTransaction(async (session) => {
    if (input.sourceKey) {
      const before = await VendorInvoiceModel.findOne({ 'adjustment.sourceKey': input.sourceKey }).session(session);
      if (before) return { entry: before as IVendorInvoice, created: false };
    }
    let payout = input.targetId ? await VendorPayoutModel.findById(input.targetId).session(session) : null;
    const invoice = input.targetId && !payout ? await VendorInvoiceModel.findById(input.targetId).session(session) : null;
    if (input.targetId && !payout && !invoice) throw new NotFoundError('Payout not found');
    if (invoice) payout = await payoutOfInvoice(invoice, session);

    const paid = payout?.status === 'PAID' || (!payout && invoice?.status === 'PAID');
    const locked = paid || payout?.status === 'PROCESSING';
    if (locked && input.whenLocked === 'REFUSE') {
      throw paid ? LOCKED() : new ConflictError('The bank transfer is already on its way. Mark it failed first, or put this on the vendor’s next payout.', 'PAYOUT_PROCESSING');
    }
    const joins = !locked;
    number ??= await getNextNumber('VENDOR_INVOICE');
    const [entry] = await VendorInvoiceModel.create([{
      number, kind: 'ADJUSTMENT', vendorId: input.vendorId, serviceRequestIds: [], amount: roundMoney(input.amount),
      commissionBreakup: { grossAmount: 0, commissionRate: 0, commissionAmount: 0, cashKept: 0, netPayable: roundMoney(input.amount) },
      businessCategories: invoice?.businessCategories ?? payout?.businessCategories,
      status: 'APPROVED', approvedAt: new Date(), ...(input.approvedBy ? { approvedBy: input.approvedBy } : { autoCreated: true }),
      ...(input.hold ? { hold: input.hold } : {}),
      ...(joins && payout ? { payoutId: payout._id } : {}),
      adjustment: {
        type: input.type, reason, sourceKey: input.sourceKey, serviceRequestId: input.serviceRequestId,
        ...(joins && invoice ? { attachedToInvoiceId: invoice._id } : {}),
        ...(!joins ? { correctsInvoiceId: invoice?._id, correctsPayoutId: payout?._id } : {}),
      },
    }], { session });

    if (joins && payout) {
      payout.vendorInvoiceIds.push(entry._id as Types.ObjectId);
      const rows = await VendorInvoiceModel.find({ _id: { $in: payout.vendorInvoiceIds } }).select('amount').session(session).lean();
      payout.amount = sumMoney(rows.map(row => row.amount));
      await payout.save({ session });
    } else if (joins && invoice) {
      // Touches the invoice so a payout being made from it at this moment
      // collides with us and picks the entry up on its second try.
      await VendorInvoiceModel.updateOne({ _id: invoice._id }, { $currentDate: { updatedAt: true } }, { session });
    }
    return { entry: entry as IVendorInvoice, created: true };
  });

  let result: { entry: IVendorInvoice; created: boolean };
  try {
    result = await save();
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const before = await VendorInvoiceModel.findOne({ 'adjustment.sourceKey': input.sourceKey });
    if (!before) throw error;
    result = { entry: before, created: false };
  }
  if (!result.created) return result;

  const { entry } = result;
  const log = { user: actor, action: 'ADJUSTED', module: 'vendors', reason, newValue: { type: input.type, amount: entry.amount, entry: entry.number } };
  await logActivity({ ...log, entityType: 'VENDOR_INVOICE', entityId: String(entry._id) });
  const shownOn = entry.payoutId ?? entry.adjustment?.attachedToInvoiceId;
  if (shownOn) await logActivity({ ...log, entityType: entry.payoutId ? 'VENDOR_PAYOUT' : 'VENDOR_INVOICE', entityId: shownOn.toString() });
  return result;
}

export async function listVendorPayouts(params: ListVendorFinanceParams) {
  const filter: Record<string, unknown> = {};
  if (params.vendorId !== undefined) filter.vendorId = params.vendorId;
  if (params.status) filter.status = params.status;

  const skip = (params.page - 1) * params.limit;
  const query = VendorPayoutModel.find(filter).skip(skip).limit(params.limit).sort({ createdAt: -1 });
  if (params.forVendor) query.select(HIDDEN_FROM_VENDOR.payout);
  const [items, total] = await Promise.all([query, VendorPayoutModel.countDocuments(filter)]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

/**
 * One vendor invoice per paid partner job, made by the server so nobody has
 * to bill jobs by hand: it waits under Payouts → "To approve". Skips (and
 * says why) when the job is not a vendor job, not paid yet, already settled,
 * a free repeat visit, or the vendor has no commission rate for the service.
 */
export async function autoSettleVendorJob(serviceRequestId: string, actor: AccessTokenPayload): Promise<{ created: boolean; reason?: string; number?: string }> {
  const job = await ServiceRequestModel.findById(serviceRequestId).select('assigneeType assigneeId status number').lean();
  if (!job || job.assigneeType !== 'VENDOR' || !job.assigneeId) return { created: false, reason: 'Not a partner vendor job' };
  if (!SETTLEABLE_JOB_STATUSES.includes(job.status)) return { created: false, reason: 'Not paid yet' };
  if (await VendorInvoiceModel.exists({ serviceRequestIds: job._id })) return { created: false, reason: 'Already settled' };
  try {
    const invoice = await createVendorInvoice({ vendorId: job.assigneeId.toString(), serviceRequestIds: [serviceRequestId], grossAmount: 0, autoCreated: true }, actor);
    return { created: true, number: invoice.number };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Could not settle';
    if (!(error instanceof ConflictError)) console.error(`[vendorFinance] auto settlement for job ${job.number} failed`, error);
    return { created: false, reason };
  }
}

/**
 * Catches up on paid partner jobs that have no vendor invoice yet (jobs paid
 * before auto-settling existed, or where it failed), and puts the payout of a
 * recently reopened job on hold. Safe to run any time.
 */
export async function syncVendorSettlements(actor: AccessTokenPayload, days = 180) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  await holdRecentReopens(actor).catch((error) => console.error('[vendorFinance] reopened jobs check failed', error));
  const settled = await VendorInvoiceModel.distinct('serviceRequestIds');
  const jobs = await ServiceRequestModel.find({
    assigneeType: 'VENDOR', status: { $in: SETTLEABLE_JOB_STATUSES }, updatedAt: { $gte: since }, _id: { $nin: settled },
  }).select('_id number').sort({ updatedAt: -1 }).limit(200).lean();
  const created: string[] = [];
  const skipped: { job: string; reason: string }[] = [];
  for (const job of jobs) {
    const result = await autoSettleVendorJob(job._id.toString(), actor);
    if (result.created && result.number) created.push(result.number);
    else skipped.push({ job: job.number, reason: result.reason ?? 'Skipped' });
  }
  return { created, skipped };
}
