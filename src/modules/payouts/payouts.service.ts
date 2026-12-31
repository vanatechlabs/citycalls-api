import { FilterQuery, PipelineStage, Types } from 'mongoose';
import { AccessTokenPayload } from '../../lib/jwt';
import { NotFoundError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { indiaDay } from '../../lib/indiaDate';
import { ActivityLogModel } from '../audit/activityLog.model';
import { ServiceModel } from '../catalog/catalog.model';
import { MasterModel } from '../config/master.model';
import { FileModel } from '../files/files.model';
import { InvoiceModel } from '../finance/invoices.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { UserModel } from '../users/users.model';
import { VendorModel } from '../vendors/vendors.model';
import { AdjustmentType, IVendorInvoice, IVendorPayout, VendorInvoiceLine, VendorInvoiceModel, VendorPayoutModel } from '../vendors/vendorFinance.model';
import { approversOfPayout, findMoneyRecord, payoutOfInvoice } from '../vendors/vendorFinance.service';
import { bankStatusOf } from './bankStatus';
import { roundMoney, sameMoney, sumMoney } from './money';

// The office's view of vendor money: vendor invoices that are not in a payout
// yet and payouts, in one list. It only reads VendorInvoice and VendorPayout;
// every change goes through vendorFinance.service.

export const PAYOUT_STATES = ['PENDING', 'APPROVED', 'PROCESSING', 'PAID', 'FAILED', 'ON_HOLD', 'REJECTED'] as const;
export type PayoutState = (typeof PAYOUT_STATES)[number];

const NOTHING = { _id: { $in: [] } };
const id = (value: unknown) => new Types.ObjectId(String(value));

export const invoiceState = (row: Pick<IVendorInvoice, 'status' | 'hold'>): PayoutState => {
  if (row.status === 'PAID') return 'PAID';
  if (row.status === 'DISPUTED') return 'REJECTED';
  return row.hold ? 'ON_HOLD' : row.status;
};
// A payout is only ever made from approved invoices, so "PENDING" there means
// approved and ready to pay.
export const payoutState = (row: Pick<IVendorPayout, 'status' | 'hold'>): PayoutState => {
  if (row.status === 'PAID') return 'PAID';
  if (row.hold) return 'ON_HOLD';
  return row.status === 'PENDING' ? 'APPROVED' : row.status;
};

const INVOICE_STATE: Record<PayoutState, FilterQuery<IVendorInvoice>> = {
  PENDING: { status: 'PENDING', hold: null },
  APPROVED: { status: 'APPROVED', hold: null },
  REJECTED: { status: 'DISPUTED' },
  ON_HOLD: { status: { $in: ['PENDING', 'APPROVED'] }, hold: { $ne: null } },
  PROCESSING: NOTHING, PAID: NOTHING, FAILED: NOTHING,
};
const PAYOUT_STATE: Record<PayoutState, FilterQuery<IVendorPayout>> = {
  PENDING: NOTHING, REJECTED: NOTHING,
  APPROVED: { status: 'PENDING', hold: null },
  PROCESSING: { status: 'PROCESSING', hold: null },
  PAID: { status: 'PAID' },
  FAILED: { status: 'FAILED', hold: null },
  ON_HOLD: { status: { $ne: 'PAID' }, hold: { $ne: null } },
};

export interface PayoutFilters {
  q?: string;
  state?: PayoutState;
  vendorId?: string;
  businessCategory?: string;
  /** India dates, YYYY-MM-DD. They look at the payment date for paid payouts, else at the day it was made. */
  from?: string;
  to?: string;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const dayRange = (from?: string, to?: string) => {
  const range: { $gte?: Date; $lt?: Date } = {};
  if (from) range.$gte = new Date(`${from}T00:00:00+05:30`);
  if (to) range.$lt = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86_400_000);
  return from || to ? range : undefined;
};

/** Vendor invoices that stand on their own in the list: not in a payout, not travelling with another invoice. */
async function openInvoices(): Promise<FilterQuery<IVendorInvoice>> {
  // Invoices from before payoutId existed are recognised through the payout.
  const inPayout = await VendorPayoutModel.distinct('vendorInvoiceIds', { status: { $ne: 'PAID' } });
  return { status: { $in: ['PENDING', 'APPROVED', 'DISPUTED'] }, payoutId: null, 'adjustment.attachedToInvoiceId': null, _id: { $nin: inPayout } };
}

async function buildFilters(filters: PayoutFilters): Promise<{ invoices: FilterQuery<IVendorInvoice>; payouts: FilterQuery<IVendorPayout> }> {
  const invoices: FilterQuery<IVendorInvoice>[] = [await openInvoices()];
  const payouts: FilterQuery<IVendorPayout>[] = [];
  if (filters.vendorId) { invoices.push({ vendorId: id(filters.vendorId) }); payouts.push({ vendorId: id(filters.vendorId) }); }
  if (filters.businessCategory) { invoices.push({ businessCategories: filters.businessCategory }); payouts.push({ businessCategories: filters.businessCategory }); }
  const text = filters.q?.trim();
  if (text) {
    const rx = new RegExp(escapeRegex(text), 'i');
    const [vendorIds, jobIds] = await Promise.all([
      VendorModel.find({ companyName: rx }).distinct('_id'),
      ServiceRequestModel.find({ number: rx }).limit(200).distinct('_id'),
    ]);
    const direct: FilterQuery<IVendorInvoice>[] = [{ number: rx }, { serviceRequestIds: { $in: jobIds } }, { 'adjustment.serviceRequestId': { $in: jobIds } }];
    const matched = await VendorInvoiceModel.find({ $or: direct }).limit(500).distinct('_id');
    invoices.push({ $or: [...direct, { vendorId: { $in: vendorIds } }] });
    payouts.push({ $or: [{ number: rx }, { reference: rx }, { vendorId: { $in: vendorIds } }, { vendorInvoiceIds: { $in: matched } }] });
  }
  return { invoices: { $and: invoices }, payouts: payouts.length ? { $and: payouts } : {} };
}

const nameMap = <T extends { _id: unknown }>(rows: T[], name: (row: T) => string) => new Map(rows.map((row) => [String(row._id), name(row)]));

/** Adjustments waiting with an invoice that isn't in a payout yet: invoice id → rows. */
async function attachedTo(invoiceIds: unknown[]) {
  const rows = invoiceIds.length
    ? await VendorInvoiceModel.find({ 'adjustment.attachedToInvoiceId': { $in: invoiceIds }, payoutId: null, status: { $ne: 'DISPUTED' } }).sort({ createdAt: 1 }).lean()
    : [];
  const map = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = String(row.adjustment!.attachedToInvoiceId);
    map.set(key, [...(map.get(key) ?? []), row]);
  }
  return map;
}

export interface PayoutRow {
  id: string;
  record: 'INVOICE' | 'PAYOUT';
  /** JOBS = paid jobs to settle, ADJUSTMENT = an entry waiting for the next payout. */
  type: 'JOBS' | 'ADJUSTMENT' | 'PAYOUT';
  number: string;
  vendor: { id: string; name: string };
  state: PayoutState;
  /** What the vendor gets, adjustments included. Negative = the vendor owes us. */
  amount: number;
  adjustments: number;
  jobNumbers: string[];
  invoiceCount: number;
  businessCategories: string[];
  reason?: string;
  reference?: string;
  paidAt?: Date;
  createdAt: Date;
}

async function toRows(refs: { _id: unknown; record: 'INVOICE' | 'PAYOUT' }[]): Promise<PayoutRow[]> {
  const idsOf = (record: string) => refs.filter((ref) => ref.record === record).map((ref) => ref._id);
  const [invoices, payouts, attached] = await Promise.all([
    VendorInvoiceModel.find({ _id: { $in: idsOf('INVOICE') } }).lean(),
    VendorPayoutModel.find({ _id: { $in: idsOf('PAYOUT') } }).lean(),
    attachedTo(idsOf('INVOICE')),
  ]);
  const inside = await VendorInvoiceModel.find({ _id: { $in: payouts.flatMap((p) => p.vendorInvoiceIds) } }).select('kind amount serviceRequestIds').lean();
  const insideById = new Map(inside.map((row) => [String(row._id), row]));
  const jobIds = [...invoices, ...inside].flatMap((row) => row.serviceRequestIds);
  const [vendors, jobs] = await Promise.all([
    VendorModel.find({ _id: { $in: [...invoices, ...payouts].map((row) => row.vendorId) } }).select('companyName').lean(),
    ServiceRequestModel.find({ _id: { $in: jobIds } }).select('number').lean(),
  ]);
  const vendorName = nameMap(vendors, (row) => row.companyName);
  const jobNumber = nameMap(jobs, (row) => row.number);
  const numbersOf = (ids: unknown[]) => ids.map((value) => jobNumber.get(String(value))).filter((value): value is string => !!value);
  const vendorOf = (value: unknown) => ({ id: String(value), name: vendorName.get(String(value)) ?? 'Vendor removed' });

  const rows = new Map<string, PayoutRow>();
  for (const row of invoices) {
    const extra = sumMoney((attached.get(String(row._id)) ?? []).map((entry) => entry.amount));
    rows.set(String(row._id), {
      id: String(row._id), record: 'INVOICE', type: row.kind === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'JOBS', number: row.number, vendor: vendorOf(row.vendorId),
      state: invoiceState(row), amount: roundMoney(row.amount + extra), adjustments: row.kind === 'ADJUSTMENT' ? row.amount : extra,
      jobNumbers: numbersOf(row.serviceRequestIds), invoiceCount: 1, businessCategories: row.businessCategories ?? [],
      reason: row.hold?.reason ?? row.rejection?.reason ?? row.adjustment?.reason, createdAt: row.createdAt,
    });
  }
  for (const row of payouts) {
    const parts = row.vendorInvoiceIds.map((value) => insideById.get(String(value))).filter((part) => !!part);
    rows.set(String(row._id), {
      id: String(row._id), record: 'PAYOUT', type: 'PAYOUT', number: row.number, vendor: vendorOf(row.vendorId), state: payoutState(row), amount: row.amount,
      adjustments: sumMoney(parts.filter((part) => part.kind === 'ADJUSTMENT').map((part) => part.amount)),
      jobNumbers: numbersOf(parts.flatMap((part) => part.serviceRequestIds)), invoiceCount: parts.filter((part) => part.kind !== 'ADJUSTMENT').length,
      businessCategories: row.businessCategories ?? [], reason: row.hold?.reason ?? (row.status === 'FAILED' ? row.failure?.reason : undefined),
      reference: row.reference, paidAt: row.paidAt, createdAt: row.createdAt,
    });
  }
  return refs.map((ref) => rows.get(String(ref._id))).filter((row): row is PayoutRow => !!row);
}

export async function listPayouts(filters: PayoutFilters, page: number, limit: number) {
  const { invoices, payouts } = await buildFilters(filters);
  const range = dayRange(filters.from, filters.to);
  const invoiceMatch: FilterQuery<IVendorInvoice> = { $and: [invoices, filters.state ? INVOICE_STATE[filters.state] : {}, range ? { createdAt: range } : {}] };
  const payoutMatch: FilterQuery<IVendorPayout> = { $and: [payouts, filters.state ? PAYOUT_STATE[filters.state] : {}, range ? { $or: [{ status: 'PAID', paidAt: range }, { status: { $ne: 'PAID' }, createdAt: range }] } : {}] };
  const sortAt = filters.state === 'PAID' ? { $ifNull: ['$paidAt', '$createdAt'] } : '$createdAt';
  const [result] = await VendorInvoiceModel.aggregate<{ rows: { _id: Types.ObjectId; record: 'INVOICE' | 'PAYOUT' }[]; count: { n: number }[] }>([
    { $match: invoiceMatch },
    { $project: { record: { $literal: 'INVOICE' }, sortAt: '$createdAt' } },
    { $unionWith: { coll: VendorPayoutModel.collection.name, pipeline: [{ $match: payoutMatch }, { $project: { record: { $literal: 'PAYOUT' }, sortAt } }] } } as PipelineStage.UnionWith,
    { $sort: { sortAt: -1, _id: -1 } },
    { $facet: { rows: [{ $skip: (page - 1) * limit }, { $limit: limit }], count: [{ $count: 'n' }] } },
  ]);
  return { items: await toRows(result?.rows ?? []), meta: buildPaginationMeta(page, limit, result?.count[0]?.n ?? 0) };
}

type Tile = { count: number; amount: number };

/** The tiles above the list. Counts follow vendor, category and search, not the state or dates picked. */
export async function payoutSummary(filters: Pick<PayoutFilters, 'q' | 'vendorId' | 'businessCategory'>) {
  const { invoices, payouts } = await buildFilters(filters);
  const monthStart = new Date(`${indiaDay(new Date()).slice(0, 7)}-01T00:00:00+05:30`);
  const [openRows, openPayouts, paidRows, categoryKeys] = await Promise.all([
    VendorInvoiceModel.find(invoices).select('amount status hold kind vendorId').lean(),
    VendorPayoutModel.find({ $and: [payouts, { status: { $ne: 'PAID' } }] }).select('amount status hold').lean(),
    VendorPayoutModel.aggregate<{ count: number; amount: number }>([{ $match: { $and: [payouts, { status: 'PAID', paidAt: { $gte: monthStart } }] } }, { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
    VendorInvoiceModel.distinct('businessCategories'),
  ]);
  const categories = await MasterModel.find({ masterType: 'BUSINESS_CATEGORY', key: { $in: categoryKeys } }).select('key label').lean();
  const attached = await attachedTo(openRows.map((row) => row._id));
  const tiles = Object.fromEntries(PAYOUT_STATES.map((state) => [state, { count: 0, amount: 0 }])) as Record<PayoutState, Tile>;
  const add = (tile: Tile, amount: number) => { tile.count += 1; tile.amount = roundMoney(tile.amount + amount); };
  const readyToPay = { count: 0, amount: 0 };
  const waiting = new Map<string, Tile>();
  for (const row of openRows) {
    const net = sumMoney([row.amount, ...(attached.get(String(row._id)) ?? []).map((entry) => entry.amount)]);
    add(tiles[invoiceState(row)], net);
    if (row.kind === 'ADJUSTMENT' && row.status === 'APPROVED' && !row.hold) {
      const tile = waiting.get(String(row.vendorId)) ?? { count: 0, amount: 0 };
      add(tile, net);
      waiting.set(String(row.vendorId), tile);
    }
  }
  for (const row of openPayouts) {
    const state = payoutState(row);
    add(tiles[state], row.amount);
    if (state === 'APPROVED') add(readyToPay, row.amount);
  }
  const { PAID: _paid, ...open } = tiles;
  void _paid;
  return {
    ...open,
    PAID_THIS_MONTH: { count: paidRows[0]?.count ?? 0, amount: roundMoney(paidRows[0]?.amount ?? 0) },
    readyToPay,
    /** Entries that go on a vendor's next payout by themselves. */
    waitingForNextPayout: [...waiting].map(([vendorId, tile]) => ({ vendorId, ...tile })),
    /** The kinds of work in the list. Finance staff may not open the masters, so the names come along. */
    categories: categoryKeys.map((key) => ({ key, label: categories.find((item) => item.key === key)?.label ?? key })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}

// ─── One payout in full ─────────────────────────────────────────────────────

interface CalculationLine extends Omit<VendorInvoiceLine, 'serviceRequestId' | 'invoiceId'> {
  serviceRequestId: string;
  jobNumber: string;
  service?: string;
  jobStatus?: string;
  invoiceNumber: string;
  vendorInvoiceNumber: string;
  /** Worked out now from the customer's bill: the invoice is older than saved lines. */
  derived?: boolean;
}

type LeanInvoice = Pick<IVendorInvoice, 'number' | 'amount' | 'kind' | 'lines' | 'serviceRequestIds' | 'commissionBreakup' | 'adjustment' | 'createdAt' | 'approvedBy' | 'approvedAt' | 'status' | 'autoCreated'> & { _id: unknown };

async function linesOf(invoices: LeanInvoice[]): Promise<CalculationLine[]> {
  const jobIds = invoices.flatMap((row) => row.serviceRequestIds);
  if (!jobIds.length) return [];
  const [jobs, bills] = await Promise.all([
    ServiceRequestModel.find({ _id: { $in: jobIds } }).select('number status serviceId').lean(),
    InvoiceModel.find({ serviceRequestId: { $in: jobIds }, status: { $ne: 'CANCELLED' } }).select('number serviceRequestId total taxBreakup').lean(),
  ]);
  const services = nameMap(await ServiceModel.find({ _id: { $in: jobs.map((job) => job.serviceId) } }).select('name').lean(), (row) => row.name);
  const jobById = new Map(jobs.map((job) => [String(job._id), job]));
  const billByJob = new Map(bills.map((bill) => [String(bill.serviceRequestId), bill]));

  return invoices.flatMap((row) => row.serviceRequestIds.map((jobId): CalculationLine => {
    const job = jobById.get(String(jobId));
    const bill = billByJob.get(String(jobId));
    const about = {
      serviceRequestId: String(jobId), jobNumber: job?.number ?? 'Job removed', service: job ? services.get(String(job.serviceId)) : undefined,
      jobStatus: job?.status, invoiceNumber: bill?.number ?? '', vendorInvoiceNumber: row.number,
    };
    const saved = row.lines?.find((line) => String(line.serviceRequestId) === String(jobId));
    if (saved) {
      const { jobAmount, taxes, commissionRate, commissionAmount, cashKept, net, businessCategory } = saved;
      return { ...about, jobAmount, taxes, commissionRate, commissionAmount, cashKept, net, businessCategory };
    }
    const only = row.serviceRequestIds.length === 1;
    const breakup = row.commissionBreakup;
    const jobAmount = only ? breakup.grossAmount : roundMoney(bill?.total ?? 0);
    const commissionAmount = only ? breakup.commissionAmount : roundMoney((jobAmount * breakup.commissionRate) / 100);
    const cashKept = only ? breakup.cashKept ?? 0 : 0;
    const tax = bill?.taxBreakup;
    return {
      ...about, jobAmount, taxes: sumMoney([tax?.cgst ?? 0, tax?.sgst ?? 0, tax?.igst ?? 0]), commissionRate: breakup.commissionRate, commissionAmount, cashKept,
      net: roundMoney(jobAmount - commissionAmount - cashKept), derived: true,
    };
  }));
}

const totalOf = (rows: LeanInvoice[], type: AdjustmentType) => sumMoney(rows.filter((row) => row.adjustment?.type === type).map((row) => row.amount));

/** Every step from what the customer paid to what the vendor gets, from the saved figures. */
function calculationOf(invoices: LeanInvoice[], lines: CalculationLine[], stored: number) {
  const jobs = invoices.filter((row) => row.kind !== 'ADJUSTMENT');
  const adjustments = invoices.filter((row) => row.kind === 'ADJUSTMENT');
  const jobAmount = sumMoney(jobs.map((row) => row.commissionBreakup.grossAmount));
  const commissionAmount = sumMoney(jobs.map((row) => row.commissionBreakup.commissionAmount));
  const vendorBase = roundMoney(jobAmount - commissionAmount);
  const cashKept = sumMoney(jobs.map((row) => row.commissionBreakup.cashKept ?? 0));
  const adjustmentsTotal = sumMoney(adjustments.map((row) => row.amount));
  const net = roundMoney(vendorBase - cashKept + adjustmentsTotal);
  return {
    jobAmount, taxes: sumMoney(lines.map((line) => line.taxes)),
    commissionRate: jobAmount ? Math.round((commissionAmount / jobAmount) * 10000) / 100 : 0, commissionAmount, vendorBase, cashKept,
    bonuses: totalOf(adjustments, 'BONUS'), deductions: totalOf(adjustments, 'DEDUCTION'), corrections: totalOf(adjustments, 'CORRECTION'), refunds: totalOf(adjustments, 'REFUND'),
    adjustmentsTotal, net, addsUp: sameMoney(net, stored),
  };
}

const HISTORY_TEXT: Record<string, string> = {
  CREATED: 'Made', APPROVED: 'Approved', REJECTED: 'Rejected', HELD: 'Put on hold', RELEASED: 'Taken off hold', REOPENED: 'Put back for approval',
  ADJUSTED: 'Adjusted', PROCESSING: 'Sent to the bank', PAID: 'Marked paid', FAILED: 'Bank payment failed', RETRY: 'Ready to pay again', FILE_UPLOADED: 'Payment proof uploaded',
};

/** Who did what, read from the audit log. */
async function historyOf(payoutId: unknown, invoices: LeanInvoice[]) {
  const numberOf = new Map(invoices.map((row) => [String(row._id), row.number]));
  // An adjustment is logged on what it was added to as well.
  const invoiceIds = invoices.filter((row) => !row.adjustment || row.adjustment.type === 'REOPEN' || invoices.length === 1).map((row) => row._id);
  const logs = await ActivityLogModel.find({ $or: [
    ...(payoutId ? [{ entityType: 'VENDOR_PAYOUT', entityId: payoutId }] : []),
    { entityType: 'VENDOR_INVOICE', entityId: { $in: invoiceIds } },
  ] }).sort({ timestamp: 1 }).limit(500).lean();
  const people = nameMap(await UserModel.find({ _id: { $in: logs.map((log) => log.userId).filter(Boolean) } }).select('name').lean(), (row) => row.name);
  return logs.map((log) => {
    const value = (log.newValue ?? {}) as { amount?: number; netPayable?: number; type?: string; sameApprover?: boolean };
    return {
      id: String(log._id), at: log.timestamp, action: log.action, text: HISTORY_TEXT[log.action] ?? log.action,
      about: log.entityType === 'VENDOR_INVOICE' ? numberOf.get(String(log.entityId)) : undefined,
      by: { name: log.userId ? people.get(String(log.userId)) ?? 'Unknown user' : 'System', role: log.userRole },
      reason: log.reason, amount: value.amount ?? value.netPayable, adjustmentType: value.type,
      ...(value.sameApprover ? { note: 'Paid by the person who approved it (Super Admin)' } : {}),
    };
  });
}

export interface PayoutRights { approve: boolean; pay: boolean }

function actionsFor(type: PayoutRow['type'], state: PayoutState, amount: number, rights: PayoutRights): string[] {
  const record = type === 'PAYOUT' ? 'PAYOUT' : 'INVOICE';
  // Below zero the vendor owes us (they kept the customer's cash) and pays us,
  // which is recorded the same way. A deduction on its own waits for their next payout.
  const canPayAlone = amount > 0 || (type === 'JOBS' && amount < 0);
  const approver: Record<string, string[]> = record === 'INVOICE'
    ? { PENDING: ['approve', 'reject', 'hold', 'adjust'], APPROVED: [...(canPayAlone ? ['createPayout'] : []), 'reject', 'hold', 'adjust'], ON_HOLD: ['release', 'reject', 'adjust'], REJECTED: ['release'] }
    : { APPROVED: ['hold', 'adjust'], FAILED: ['hold', 'adjust'], ON_HOLD: ['release', 'adjust'], PROCESSING: ['nextPayout'], PAID: ['nextPayout'] };
  const payer: Record<string, string[]> = record === 'PAYOUT' ? { APPROVED: ['pay', 'process', 'fail'], PROCESSING: ['pay', 'fail'], FAILED: ['retry'] } : {};
  return [...(rights.pay ? payer[state] ?? [] : []), ...(rights.approve ? approver[state] ?? [] : [])];
}

export async function payoutDetail(recordId: string, user: AccessTokenPayload, rights: PayoutRights) {
  let found = await findMoneyRecord(recordId);
  // A link to an invoice opens the payout it went into.
  if (found.record === 'INVOICE') {
    const payout = await payoutOfInvoice(found.doc);
    if (payout) found = { record: 'PAYOUT', doc: payout };
  }
  const { record } = found;
  const payout = found.record === 'PAYOUT' ? found.doc : null;
  const invoices: LeanInvoice[] = payout
    ? await VendorInvoiceModel.find({ _id: { $in: payout.vendorInvoiceIds } }).sort({ createdAt: 1 }).lean()
    : [(found.doc as IVendorInvoice).toObject<LeanInvoice>(), ...((await attachedTo([found.doc._id])).get(String(found.doc._id)) ?? [])];
  const lines = await linesOf(invoices);
  const stored = payout ? payout.amount : sumMoney(invoices.map((row) => row.amount));
  const state = payout ? payoutState(payout) : invoiceState(found.doc as IVendorInvoice);
  // Said before they try: the person who approved a payout can't record it as paid.
  const mayPay = payout && user.role !== 'SUPER_ADMIN' && ['APPROVED', 'PROCESSING'].includes(state);
  const [[row], history, bank, waiting, approvers, evidence, users] = await Promise.all([
    toRows([{ _id: found.doc._id, record }]),
    historyOf(payout?._id, invoices),
    bankStatusOf([found.doc.vendorId]),
    payout ? [] : VendorInvoiceModel.find({ vendorId: found.doc.vendorId, kind: 'ADJUSTMENT', status: 'APPROVED', payoutId: null, hold: null, 'adjustment.attachedToInvoiceId': null, _id: { $ne: found.doc._id } }).lean(),
    mayPay ? approversOfPayout(payout) : new Set<string>(),
    payout?.evidenceFileId ? FileModel.findOne({ _id: payout.evidenceFileId, deletedAt: null }).select('mimeType').lean() : null,
    UserModel.find({ _id: { $in: [...invoices.map((item) => item.approvedBy), payout?.paidBy].filter(Boolean) } }).select('name').lean(),
  ]);
  if (!row) throw new NotFoundError('Payout not found');
  const nameOf = nameMap(users, (item) => item.name);
  const entry = (item: LeanInvoice) => ({
    id: String(item._id), number: item.number, type: item.adjustment!.type, amount: item.amount, reason: item.adjustment!.reason, at: item.createdAt,
    by: item.approvedBy ? nameOf.get(String(item.approvedBy)) ?? 'Unknown user' : 'System',
  });
  return {
    ...row,
    status: found.doc.status,
    calculation: calculationOf(invoices, lines, stored),
    lines,
    adjustmentEntries: invoices.filter((item) => item.kind === 'ADJUSTMENT').map(entry),
    /** Added by themselves when this vendor's payout is made. */
    waitingForNextPayout: waiting.map((item) => entry(item as LeanInvoice)),
    approvals: invoices.filter((item) => item.kind !== 'ADJUSTMENT' && item.approvedAt).map((item) => ({ number: item.number, by: item.approvedBy ? nameOf.get(String(item.approvedBy)) : undefined, at: item.approvedAt })),
    bank: bank.get(String(found.doc.vendorId)) ?? null,
    hold: found.doc.hold ? { at: found.doc.hold.at, reason: found.doc.hold.reason, source: found.doc.hold.source } : null,
    failure: payout?.failure ? { at: payout.failure.at, reason: payout.failure.reason } : null,
    paidBy: payout?.paidBy ? nameOf.get(String(payout.paidBy)) : undefined,
    sameApprover: payout?.sameApprover ?? false,
    note: payout?.note,
    /** Opened through GET /payouts/:id/proof. */
    evidence: evidence ? { mimeType: evidence.mimeType } : null,
    history,
    actions: actionsFor(row.type, state, stored, rights),
    payBlockedReason: approvers.has(user.sub) ? 'You approved this payout, so someone else has to record the payment.' : undefined,
  };
}

export type PayoutDetail = Awaited<ReturnType<typeof payoutDetail>>;

export type PayoutCalculation = ReturnType<typeof calculationOf>;

/** The calculation behind many rows at once, for the Excel file: row id → figures. */
export async function calculationsFor(rows: PayoutRow[]): Promise<Map<string, PayoutCalculation>> {
  const idsOf = (record: string) => rows.filter((row) => row.record === record).map((row) => row.id);
  const payouts = await VendorPayoutModel.find({ _id: { $in: idsOf('PAYOUT') } }).select('vendorInvoiceIds').lean();
  const single = idsOf('INVOICE');
  const [invoices, attached] = await Promise.all([
    VendorInvoiceModel.find({ _id: { $in: [...single, ...payouts.flatMap((payout) => payout.vendorInvoiceIds)] } }).lean<LeanInvoice[]>(),
    attachedTo(single),
  ]);
  const byId = new Map(invoices.map((row) => [String(row._id), row]));
  const parts = new Map<string, LeanInvoice[]>([
    ...payouts.map((payout) => [String(payout._id), payout.vendorInvoiceIds.map((value) => byId.get(String(value))).filter((row): row is LeanInvoice => !!row)] as const),
    ...single.map((value) => [value, [byId.get(value), ...(attached.get(value) ?? [])].filter((row): row is LeanInvoice => !!row)] as const),
  ]);
  const lines = await linesOf([...parts.values()].flat());
  const linesByInvoice = new Map<string, CalculationLine[]>();
  for (const line of lines) linesByInvoice.set(line.vendorInvoiceNumber, [...(linesByInvoice.get(line.vendorInvoiceNumber) ?? []), line]);
  return new Map(rows.map((row) => {
    const own = parts.get(row.id) ?? [];
    return [row.id, calculationOf(own, own.flatMap((invoice) => linesByInvoice.get(invoice.number) ?? []), row.amount)];
  }));
}
