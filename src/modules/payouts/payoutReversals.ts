import { Types } from 'mongoose';
import { AccessTokenPayload } from '../../lib/jwt';
import { logActivity } from '../../lib/auditLog';
import { CreditNoteModel, ICreditNote } from '../finance/creditDebitNotes.model';
import { InvoiceModel } from '../finance/invoices.model';
import { IServiceRequest, ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { IVendorInvoice, MoneyHold, VendorInvoiceModel, VendorPayoutModel } from '../vendors/vendorFinance.model';
import { addAdjustment, inTransaction, payoutOfInvoice } from '../vendors/vendorFinance.service';
import { roundMoney, rupeeText, vendorShare } from './money';

// What happens to a vendor's money when a job they were settled for goes
// backwards: the customer is refunded, or the job is reopened free of charge.
// Never a second payout for the same job.

const FINISHED = ['SERVICE_COMPLETED', 'CUSTOMER_CONFIRMATION_PENDING', 'PAYMENT_PENDING', 'PARTIALLY_PAID', 'PAID', 'FOLLOW_UP_PENDING', 'HAPPY_CALL_PENDING', 'CLOSED'];

type RepeatVisit = Pick<IServiceRequest, 'isReopen' | 'status' | 'number' | 'assigneeType' | 'assigneeId'> & { billing?: string };

/** The commission rate a job was settled at. */
function rateFor(settlement: IVendorInvoice, billId: unknown): number {
  return settlement.lines?.find((line) => String(line.invoiceId) === String(billId))?.commissionRate ?? settlement.commissionBreakup.commissionRate;
}

// ─── Refunds ────────────────────────────────────────────────────────────────

/**
 * A credit note gives money back to the customer, so the vendor's share of it
 * comes off: refund less our commission on it, at the rate the job was
 * settled at. Refunding the whole bill takes back exactly what the job
 * earned. Returns the entry, or null when no vendor was settled for the job.
 */
export async function deductRefund(note: Pick<ICreditNote, '_id' | 'invoiceId' | 'amount' | 'number'>, actor: AccessTokenPayload): Promise<IVendorInvoice | null> {
  const bill = await InvoiceModel.findById(note.invoiceId).select('serviceRequestId total').lean();
  if (!bill?.serviceRequestId) return null;
  const settlement = await VendorInvoiceModel.findOne({ serviceRequestIds: bill.serviceRequestId as unknown as Types.ObjectId });
  if (!settlement) return null;

  const earlier = await CreditNoteModel.find({ invoiceId: note.invoiceId, _id: { $lt: note._id } }).select('amount').lean();
  // Notes beyond the bill itself can't take back more than the job earned.
  const before = Math.min(earlier.reduce((sum, row) => sum + row.amount, 0), bill.total);
  const after = Math.min(before + note.amount, bill.total);
  const rate = rateFor(settlement, bill._id);
  const share = roundMoney(vendorShare(after, rate) - vendorShare(before, rate));
  if (share <= 0) return null;

  const job = await ServiceRequestModel.findById(bill.serviceRequestId).select('number').lean();
  const { entry } = await addAdjustment({
    vendorId: settlement.vendorId.toString(), type: 'REFUND', amount: -share, targetId: String(settlement._id), whenLocked: 'NEXT_PAYOUT',
    reason: `${rupeeText(note.amount)} was refunded to the customer for job ${job?.number ?? ''} (credit note ${note.number}). Your share of it is taken off.`,
    sourceKey: `refund:${String(note._id)}`, serviceRequestId: bill.serviceRequestId as unknown as Types.ObjectId,
  }, actor);
  return entry;
}

/** Refunds given before the job was settled with its vendor. */
export async function deductEarlierRefunds(settlement: IVendorInvoice, actor: AccessTokenPayload): Promise<void> {
  const notes = await CreditNoteModel.find({ invoiceId: { $in: (settlement.lines ?? []).map((line) => line.invoiceId) } }).sort({ _id: 1 }).lean();
  for (const note of notes) await deductRefund(note, actor);
}

// ─── Free repeat visits ─────────────────────────────────────────────────────

/**
 * A paid job was reopened free of charge. Its vendor invoice or payout goes on
 * hold until the office looks at it. When the vendor has already been paid, a
 * ₹0 entry waits on hold instead, so the office either deducts the money on
 * the next payout or lets it go. Each repeat visit is handled once: a hold
 * the office took off is not put back.
 *
 * Returns the hold it placed on this job's unpaid money, if any.
 */
export async function holdPayoutForReopenedJob(originalServiceRequestId: string | Types.ObjectId, actor: AccessTokenPayload): Promise<MoneyHold | null> {
  const settlement = await VendorInvoiceModel.findOne({ serviceRequestIds: originalServiceRequestId as Types.ObjectId });
  if (!settlement) return null;
  const [job, repeat] = await Promise.all([
    ServiceRequestModel.findById(originalServiceRequestId).select('number').lean(),
    ServiceRequestModel.findOne({ originalServiceRequestId, isReopen: true }).sort({ createdAt: -1 }).lean<RepeatVisit & { _id: Types.ObjectId }>(),
  ]);
  if (!job || !repeat || repeat.billing === 'CHARGEABLE' || repeat.status === 'CANCELLED') return null;
  // The same vendor has already put it right for free: nothing to hold.
  const sameVendor = repeat.assigneeType === 'VENDOR' && String(repeat.assigneeId) === String(settlement.vendorId);
  if (sameVendor && FINISHED.includes(repeat.status)) return null;

  const placed = await inTransaction(async (session) => {
    const payout = await payoutOfInvoice(settlement, session);
    const live = await VendorInvoiceModel.findById(settlement._id).session(session);
    if (!live || live.heldForJobs?.some((id) => String(id) === String(repeat._id))) return { done: true as const };
    if (live.status === 'PAID' || payout?.status === 'PAID' || payout?.status === 'PROCESSING') return { done: false as const, payout };
    if (live.status === 'DISPUTED') return { done: true as const };

    const current = payout?.hold ?? live.hold;
    const why = `Job ${job.number} was reopened free of charge (repeat visit ${repeat.number}). Make sure the repair is finished before paying.`;
    const hold: MoneyHold = { at: current?.at ?? new Date(), by: current?.by, source: current?.source ?? 'REOPEN', reason: (current ? `${current.reason} ${why}` : why).slice(0, 500) };
    await VendorInvoiceModel.updateOne({ _id: live._id }, { $push: { heldForJobs: repeat._id }, ...(payout ? {} : { $set: { hold } }) }, { session });
    if (payout) await VendorPayoutModel.updateOne({ _id: payout._id }, { $set: { hold } }, { session });
    return { done: true as const, hold, payout };
  });

  if (placed.done) {
    if (!placed.hold) return null;
    await logActivity({ entityType: placed.payout ? 'VENDOR_PAYOUT' : 'VENDOR_INVOICE', entityId: String(placed.payout?._id ?? settlement._id), user: actor, action: 'HELD', module: 'vendors', reason: placed.hold.reason });
    return placed.hold;
  }

  const line = settlement.lines?.find((row) => String(row.serviceRequestId) === String(originalServiceRequestId));
  const earned = line ? roundMoney(line.jobAmount - line.commissionAmount)
    : settlement.serviceRequestIds.length === 1 ? roundMoney(settlement.commissionBreakup.grossAmount - settlement.commissionBreakup.commissionAmount) : null;
  await addAdjustment({
    vendorId: settlement.vendorId.toString(), type: 'REOPEN', amount: 0, targetId: String(settlement._id), whenLocked: 'NEXT_PAYOUT',
    reason: `Job ${job.number} was reopened for a free repeat visit (${repeat.number}).`,
    sourceKey: `reopen:${String(repeat._id)}`, serviceRequestId: new Types.ObjectId(String(originalServiceRequestId)),
    hold: {
      at: new Date(), source: 'REOPEN',
      reason: `Job ${job.number} was reopened free of charge after it was paid${placed.payout ? ` in ${placed.payout.number}` : ''}${earned === null ? '' : ` (the vendor earned ${rupeeText(earned)} on it)`}. Add a deduction here, or release this if the same vendor repeats the work.`,
    },
  }, actor);
  return null;
}

/** Last check before money moves: one of these jobs may have been reopened since. */
export async function holdReopenedInvoice(invoice: IVendorInvoice, actor: AccessTokenPayload): Promise<MoneyHold | null> {
  if (!invoice.serviceRequestIds.length) return null;
  const reopened = await ServiceRequestModel.find({ _id: { $in: invoice.serviceRequestIds }, status: 'REOPENED' }).select('_id').lean();
  let hold: MoneyHold | null = null;
  for (const job of reopened) hold = (await holdPayoutForReopenedJob(job._id, actor)) ?? hold;
  return hold;
}

/** Catches reopened jobs nobody told us about. Older ones are caught on approval. */
export async function holdRecentReopens(actor: AccessTokenPayload, days = 7): Promise<void> {
  const jobs = await ServiceRequestModel.find({ status: 'REOPENED', assigneeType: 'VENDOR', updatedAt: { $gte: new Date(Date.now() - days * 86_400_000) } }).select('_id').limit(200).lean();
  for (const job of jobs) await holdPayoutForReopenedJob(job._id, actor);
}
