import { PipelineStage, Types } from 'mongoose';
import { CreditNoteModel } from '../finance/creditDebitNotes.model';
import { InvoiceModel } from '../finance/invoices.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { VendorModel } from '../vendors/vendors.model';
import { VendorInvoiceModel, VendorPayoutModel } from '../vendors/vendorFinance.model';
import { SETTLEABLE_JOB_STATUSES, cleanReference } from '../vendors/vendorFinance.service';
import { rupeeText, sumMoney } from './money';

// "Check for problems": compares jobs, customer bills, vendor invoices and
// payouts with each other. It only reports. Nothing here changes a record.

export interface PayoutProblem {
  text: string;
  vendor?: string;
  /** Opens in the payouts list when it is a vendor invoice or payout. */
  recordId?: string;
  number?: string;
  jobNumber?: string;
  amount?: number;
  since?: Date;
}
export interface ProblemGroup { code: string; title: string; help: string; count: number; items: PayoutProblem[] }

/** Shown per group; the count is always the full number. */
const SHOWN = 200;
const OFF_BY = 0.005;

type Found = PayoutProblem & { vendorId?: unknown };
type InvoiceRow = { _id: Types.ObjectId; number: string; vendorId: Types.ObjectId; amount: number; createdAt: Date };

const differs = (a: unknown, b: unknown) => ({ $gt: [{ $abs: { $subtract: [a, b] } }, OFF_BY] });
const total = (path: string) => ({ $ifNull: [path, 0] });

async function jobsWithoutInvoice(): Promise<Found[]> {
  const settled = await VendorInvoiceModel.distinct('serviceRequestIds');
  const jobs = await ServiceRequestModel.find({
    assigneeType: 'VENDOR', assigneeId: { $ne: null }, status: { $in: [...SETTLEABLE_JOB_STATUSES, 'REOPENED'] }, _id: { $nin: settled },
    // A free repeat visit pays nothing, so it has no vendor invoice.
    $nor: [{ isReopen: true, billing: 'NO_CHARGE' }],
  }).select('number assigneeId updatedAt').lean();
  const bills = await InvoiceModel.find({ serviceRequestId: { $in: jobs.map((job) => job._id) }, status: 'PAID', total: { $gt: 0 } }).select('serviceRequestId total').lean();
  const paid = new Map(bills.map((bill) => [String(bill.serviceRequestId), bill.total]));
  return jobs.filter((job) => paid.has(String(job._id))).map((job) => ({
    text: `Job ${job.number} is done and paid (${rupeeText(paid.get(String(job._id))!)}), but the vendor has no invoice for it. Check the vendor’s commission rate for this service.`,
    vendorId: job.assigneeId, jobNumber: job.number, amount: paid.get(String(job._id)), since: job.updatedAt,
  }));
}

async function approvedWithoutPayout(): Promise<Found[]> {
  const inPayout = await VendorPayoutModel.distinct('vendorInvoiceIds');
  const rows = await VendorInvoiceModel.find({ kind: { $ne: 'ADJUSTMENT' }, status: 'APPROVED', hold: null, payoutId: null, _id: { $nin: inPayout } }).sort({ createdAt: 1 }).lean();
  return rows.map((row) => ({
    text: `${row.number} is approved, but no payout was made for it yet.`, vendorId: row.vendorId, recordId: String(row._id), number: row.number, amount: row.amount, since: row.approvedAt ?? row.createdAt,
  }));
}

async function wrongAmounts(): Promise<Found[]> {
  const breakup = '$commissionBreakup';
  const [badMaths, badBills, badPayouts] = await Promise.all([
    VendorInvoiceModel.aggregate<InvoiceRow & { expected: number }>([
      { $set: { expected: { $subtract: [{ $subtract: [`${breakup}.grossAmount`, `${breakup}.commissionAmount`] }, total(`${breakup}.cashKept`)] } } },
      { $match: { $expr: { $cond: [{ $eq: ['$kind', 'ADJUSTMENT'] }, differs('$amount', `${breakup}.netPayable`), { $or: [differs('$expected', `${breakup}.netPayable`), differs('$amount', `${breakup}.netPayable`)] }] } } },
      { $project: { number: 1, vendorId: 1, amount: 1, createdAt: 1, expected: { $cond: [{ $eq: ['$kind', 'ADJUSTMENT'] }, `${breakup}.netPayable`, '$expected'] } } },
    ]),
    VendorInvoiceModel.aggregate<InvoiceRow & { gross: number; billed: number }>([
      { $match: { kind: { $ne: 'ADJUSTMENT' }, 'serviceRequestIds.0': { $exists: true } } },
      { $lookup: { from: InvoiceModel.collection.name, localField: 'serviceRequestIds', foreignField: 'serviceRequestId', pipeline: [{ $match: { status: { $ne: 'CANCELLED' } } }, { $project: { total: 1 } }], as: 'bills' } },
      { $set: { gross: `${breakup}.grossAmount`, billed: { $sum: '$bills.total' } } },
      { $match: { $expr: differs('$gross', '$billed') } },
      { $project: { number: 1, vendorId: 1, amount: 1, createdAt: 1, gross: 1, billed: 1 } },
    ] as PipelineStage[]),
    VendorPayoutModel.aggregate<InvoiceRow & { sum: number; found: number; expectedCount: number; unpaid: number }>([
      { $lookup: { from: VendorInvoiceModel.collection.name, localField: 'vendorInvoiceIds', foreignField: '_id', pipeline: [{ $project: { amount: 1, status: 1 } }], as: 'parts' } },
      { $set: { sum: { $sum: '$parts.amount' }, found: { $size: '$parts' }, expectedCount: { $size: '$vendorInvoiceIds' }, unpaid: { $size: { $filter: { input: '$parts', cond: { $ne: ['$$this.status', 'PAID'] } } } } } },
      { $match: { $expr: { $or: [differs('$sum', '$amount'), { $ne: ['$found', '$expectedCount'] }, { $and: [{ $eq: ['$status', 'PAID'] }, { $gt: ['$unpaid', 0] }] }] } } },
      { $project: { number: 1, vendorId: 1, amount: 1, createdAt: 1, sum: 1, found: 1, expectedCount: 1, unpaid: 1 } },
    ] as PipelineStage[]),
  ]);
  const base = (row: InvoiceRow) => ({ vendorId: row.vendorId, recordId: String(row._id), number: row.number, amount: row.amount, since: row.createdAt });
  return [
    ...badMaths.map((row) => ({ ...base(row), text: `${row.number} says ${rupeeText(row.amount)}, but job amount less commission less cash kept is ${rupeeText(row.expected)}.` })),
    ...badBills.map((row) => ({ ...base(row), text: `${row.number} was worked out from ${rupeeText(row.gross)}, but the customer’s bill now says ${rupeeText(row.billed)}.` })),
    ...badPayouts.map((row) => ({
      ...base(row),
      text: row.found !== row.expectedCount ? `${row.number} holds ${row.expectedCount} invoices, but only ${row.found} can be found.`
        : Math.abs(row.sum - row.amount) > OFF_BY ? `${row.number} says ${rupeeText(row.amount)}, but its invoices add up to ${rupeeText(row.sum)}.`
          : `${row.number} is paid, but ${row.unpaid} of its invoices ${row.unpaid === 1 ? 'is' : 'are'} not marked paid.`,
    })),
  ];
}

async function duplicates(): Promise<Found[]> {
  type Group = { _id: Types.ObjectId; rows: { id: Types.ObjectId; number: string; vendorId: Types.ObjectId; amount: number }[] };
  const twiceIn = (model: typeof VendorInvoiceModel | typeof VendorPayoutModel, field: string) => (model as typeof VendorInvoiceModel).aggregate<Group>([
    { $match: { [`${field}.0`]: { $exists: true } } },
    { $unwind: `$${field}` },
    { $group: { _id: `$${field}`, rows: { $push: { id: '$_id', number: '$number', vendorId: '$vendorId', amount: '$amount' } } } },
    { $match: { 'rows.1': { $exists: true } } },
  ]);
  const [jobs, invoices, paid] = await Promise.all([
    twiceIn(VendorInvoiceModel, 'serviceRequestIds'),
    twiceIn(VendorPayoutModel, 'vendorInvoiceIds'),
    VendorPayoutModel.find({ status: 'PAID', reference: { $nin: [null, ''] } }).select('number vendorId amount reference paidAt').sort({ paidAt: 1 }).lean(),
  ]);
  const [jobNumbers, invoiceNumbers] = await Promise.all([
    ServiceRequestModel.find({ _id: { $in: jobs.map((row) => row._id) } }).select('number').lean(),
    VendorInvoiceModel.find({ _id: { $in: invoices.map((row) => row._id) } }).select('number').lean(),
  ]);
  const numberOf = new Map([...jobNumbers, ...invoiceNumbers].map((row) => [String(row._id), row.number]));
  const about = (group: Group) => ({ vendorId: group.rows[0].vendorId, recordId: String(group.rows[1].id), number: group.rows.map((row) => row.number).join(', '), amount: group.rows[1].amount });

  const byReference = new Map<string, typeof paid>();
  for (const row of paid) {
    const key = cleanReference(row.reference!).replace(/\s/g, '').toUpperCase();
    byReference.set(key, [...(byReference.get(key) ?? []), row]);
  }
  return [
    ...jobs.map((group) => ({ ...about(group), jobNumber: numberOf.get(String(group._id)), text: `Job ${numberOf.get(String(group._id)) ?? ''} is in ${group.rows.length} vendor invoices.` })),
    ...invoices.map((group) => ({ ...about(group), text: `${numberOf.get(String(group._id)) ?? 'An invoice'} is in ${group.rows.length} payouts.` })),
    ...[...byReference.values()].filter((rows) => rows.length > 1).map((rows) => ({
      vendorId: rows[1].vendorId, recordId: String(rows[1]._id), number: rows.map((row) => row.number).join(', '), amount: sumMoney(rows.map((row) => row.amount)), since: rows[1].paidAt,
      text: `The same bank reference is on ${rows.length} payouts. Fine if it was one transfer for all of them; otherwise one is wrong.`,
    })),
  ];
}

async function paidWithoutProof(): Promise<Found[]> {
  const [payouts, inPayout] = await Promise.all([
    VendorPayoutModel.find({ status: 'PAID', $or: [{ reference: { $in: [null, ''] } }, { reference: /^\s+$/ }, { paidAt: null }] }).lean(),
    VendorPayoutModel.distinct('vendorInvoiceIds'),
  ]);
  const loose = await VendorInvoiceModel.find({ status: 'PAID', _id: { $nin: inPayout } }).lean();
  return [
    ...payouts.map((row) => ({ vendorId: row.vendorId, recordId: String(row._id), number: row.number, amount: row.amount, since: row.paidAt ?? row.createdAt, text: `${row.number} is marked paid without a ${row.reference?.trim() ? 'payment date' : 'bank reference'}.` })),
    ...loose.map((row) => ({ vendorId: row.vendorId, recordId: String(row._id), number: row.number, amount: row.amount, since: row.createdAt, text: `${row.number} is marked paid, but it is in no payout.` })),
  ];
}

async function refundsNotDeducted(): Promise<Found[]> {
  const notes = await CreditNoteModel.find().select('invoiceId number amount createdAt').lean();
  if (!notes.length) return [];
  const [bills, done] = await Promise.all([
    InvoiceModel.find({ _id: { $in: notes.map((note) => note.invoiceId) }, serviceRequestId: { $ne: null } }).select('serviceRequestId').lean(),
    VendorInvoiceModel.distinct('adjustment.sourceKey', { 'adjustment.type': 'REFUND' }),
  ]);
  const settlements = await VendorInvoiceModel.find({ serviceRequestIds: { $in: bills.map((bill) => bill.serviceRequestId) } }).select('number vendorId serviceRequestIds commissionBreakup amount').lean();
  const known = new Set(done.map(String));
  const jobOf = new Map(bills.map((bill) => [String(bill._id), String(bill.serviceRequestId)]));
  return notes.flatMap((note) => {
    const job = jobOf.get(String(note.invoiceId));
    const settlement = job && settlements.find((row) => row.serviceRequestIds.some((value) => String(value) === job));
    // At 100% commission the vendor earned nothing, so nothing comes off.
    if (!settlement || known.has(`refund:${String(note._id)}`) || settlement.commissionBreakup.commissionRate >= 100) return [];
    return [{
      vendorId: settlement.vendorId, recordId: String(settlement._id), number: settlement.number, amount: note.amount, since: note.createdAt,
      text: `${rupeeText(note.amount)} was refunded to the customer (${note.number}), but nothing was taken off for the vendor. Add a deduction if the vendor should share it.`,
    }];
  });
}

async function freeVisitsBilled(): Promise<Found[]> {
  const free = await ServiceRequestModel.find({ isReopen: true, billing: 'NO_CHARGE' }).select('number').lean();
  const numberOf = new Map(free.map((job) => [String(job._id), job.number]));
  const rows = await VendorInvoiceModel.find({ serviceRequestIds: { $in: free.map((job) => job._id) } }).lean();
  return rows.map((row) => {
    const jobNumber = row.serviceRequestIds.map((value) => numberOf.get(String(value))).find(Boolean);
    return { vendorId: row.vendorId, recordId: String(row._id), number: row.number, jobNumber, amount: row.amount, since: row.createdAt, text: `${row.number} pays the vendor for ${jobNumber}, a free repeat visit.` };
  });
}

const CHECKS: { code: string; title: string; help: string; run: () => Promise<Found[]> }[] = [
  { code: 'JOB_NOT_INVOICED', title: 'Paid jobs the vendor has no invoice for', help: 'The vendor may be waiting for this money.', run: jobsWithoutInvoice },
  { code: 'NO_PAYOUT', title: 'Approved, but no payout made', help: 'Make a payout for these when you pay the vendor next.', run: approvedWithoutPayout },
  { code: 'WRONG_AMOUNT', title: 'Amounts that don’t add up', help: 'Check these before paying. Nothing is changed by itself.', run: wrongAmounts },
  { code: 'DUPLICATE', title: 'Possible double payments', help: 'The same job, invoice or bank reference shows up more than once.', run: duplicates },
  { code: 'NO_REFERENCE', title: 'Marked paid without proof', help: 'Paid records should always have a bank reference and a date.', run: paidWithoutProof },
  { code: 'REFUND_NOT_DEDUCTED', title: 'Refunds the vendor didn’t share', help: 'The customer got money back, but the vendor kept their full share.', run: refundsNotDeducted },
  { code: 'FREE_VISIT_BILLED', title: 'Free repeat visits being paid', help: 'A repeat visit the customer didn’t pay for should not be paid to the vendor.', run: freeVisitsBilled },
];

export async function checkPayouts(): Promise<{ checkedAt: Date; total: number; groups: ProblemGroup[] }> {
  const found = await Promise.all(CHECKS.map((check) => check.run()));
  const vendors = await VendorModel.find({ _id: { $in: found.flat().map((item) => item.vendorId).filter(Boolean) } }).select('companyName').lean();
  const nameOf = new Map(vendors.map((vendor) => [String(vendor._id), vendor.companyName]));
  const groups = CHECKS.map(({ code, title, help }, i) => ({
    code, title, help, count: found[i].length,
    items: found[i].slice(0, SHOWN).map(({ vendorId, ...item }) => ({ ...item, vendor: vendorId ? nameOf.get(String(vendorId)) : undefined })),
  }));
  return { checkedAt: new Date(), total: groups.reduce((sum, group) => sum + group.count, 0), groups };
}
