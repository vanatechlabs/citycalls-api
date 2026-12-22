import { Types } from 'mongoose';
import { PaymentReceiptModel } from './paymentReceipts.model';
import { InvoiceModel } from './invoices.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { CustomerModel } from '../customers/customers.model';
import { UserModel } from '../users/users.model';
import { isFieldRole } from '../../lib/ownFieldScope';
import { isCustomerRole } from '../../lib/ownCustomerScope';
import { ConflictError, ForbiddenError } from '../../lib/errors';
import { logActivity } from '../../lib/auditLog';
import { trigger } from '../../lib/notifications';
import { AccessTokenPayload } from '../../lib/jwt';

// Cash our own field employees collect at the door. The receipt marks the
// customer's bill paid at once; this is the office side: whose pocket the
// money is in until it is handed over, and "Mark received" when it is.
// Partner vendors keep the cash they collect; that is settled in their
// vendor invoice (cash kept is taken off what we pay them), not here.

const EMPLOYEE_COLLECTOR_ROLES = ['EMPLOYEE', 'TECHNICIAN'];
const RECEIVER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'BRANCH_MANAGER', 'FINANCE_EXECUTIVE', 'ACCOUNTANT'];
const ALL_BRANCH_ROLES = ['SUPER_ADMIN', 'ADMIN'];
const LIST_LIMIT = 300;

export type CashState = 'WITH_STAFF' | 'RECEIVED' | 'ALL';

function assertOffice(actor: AccessTokenPayload) {
  if (isFieldRole(actor.role) || isCustomerRole(actor.role)) throw new ForbiddenError('Only the office can see cash collections');
}

function branchScope(actor: AccessTokenPayload): Record<string, unknown> {
  if (ALL_BRANCH_ROLES.includes(actor.role) || !actor.branchId) return {};
  return { branchId: new Types.ObjectId(actor.branchId) };
}

function stateFilter(state: CashState): Record<string, unknown> {
  if (state === 'WITH_STAFF') return { 'handover.receivedAt': { $exists: false } };
  if (state === 'RECEIVED') return { 'handover.receivedAt': { $exists: true } };
  return {};
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export async function listCashCollections(state: CashState, actor: AccessTokenPayload) {
  assertOffice(actor);
  const employees = await UserModel.find({ role: { $in: EMPLOYEE_COLLECTOR_ROLES } }).select('_id name mobile role').lean();
  const byId = new Map(employees.map((u) => [u._id.toString(), u]));
  const receipts = await PaymentReceiptModel.find({
    method: 'CASH',
    collectedBy: { $in: employees.map((u) => u._id) },
    ...stateFilter(state),
    ...branchScope(actor),
  }).sort({ createdAt: -1 }).limit(LIST_LIMIT).lean();

  const invoices = await InvoiceModel.find({ _id: { $in: receipts.map((r) => r.invoiceId) } }).select('number serviceRequestId').lean();
  const invoiceById = new Map(invoices.map((i) => [i._id.toString(), i]));
  const jobIds = invoices.map((i) => i.serviceRequestId).filter(Boolean);
  const jobs = await ServiceRequestModel.find({ _id: { $in: jobIds } }).select('number').lean();
  const jobById = new Map(jobs.map((j) => [j._id.toString(), j]));
  const customers = await CustomerModel.find({ _id: { $in: receipts.map((r) => r.customerId) } }).select('name').lean();
  const customerById = new Map(customers.map((c) => [c._id.toString(), c]));

  const items = receipts.map((r) => {
    const invoice = invoiceById.get(r.invoiceId.toString());
    const jobId = invoice?.serviceRequestId?.toString();
    const collector = byId.get(r.collectedBy.toString());
    return {
      _id: r._id.toString(),
      number: r.number,
      amount: r.amount,
      createdAt: r.createdAt,
      invoiceId: r.invoiceId.toString(),
      invoiceNumber: invoice?.number,
      serviceRequestId: jobId,
      jobNumber: jobId ? jobById.get(jobId)?.number : undefined,
      customerName: customerById.get(r.customerId.toString())?.name,
      collector: { id: r.collectedBy.toString(), name: collector?.name ?? 'Technician', mobile: collector?.mobile },
      handover: r.handover ? { receivedAt: r.handover.receivedAt, receivedBy: r.handover.receivedBy?.toString(), note: r.handover.note } : undefined,
    };
  });

  const pending = items.filter((i) => !i.handover);
  const byCollector = new Map<string, { id: string; name: string; mobile?: string; amount: number; count: number }>();
  for (const item of pending) {
    const row = byCollector.get(item.collector.id) ?? { ...item.collector, amount: 0, count: 0 };
    row.amount = round2(row.amount + item.amount);
    row.count += 1;
    byCollector.set(item.collector.id, row);
  }
  return {
    items,
    summary: {
      withStaffAmount: round2(pending.reduce((sum, i) => sum + i.amount, 0)),
      withStaffCount: pending.length,
      byCollector: [...byCollector.values()].sort((a, b) => b.amount - a.amount),
    },
  };
}

/** The office confirms it has the cash. Each technician hears how much was counted in. */
export async function receiveCash(ids: string[], note: string | undefined, actor: AccessTokenPayload) {
  if (!RECEIVER_ROLES.includes(actor.role)) throw new ForbiddenError('Only an admin, branch manager or accounts can mark cash received');
  const unique = [...new Set(ids)].filter((id) => Types.ObjectId.isValid(id));
  if (!unique.length) throw new ConflictError('Pick the cash entries to mark received', 'NOTHING_SELECTED');
  const employees = await UserModel.find({ role: { $in: EMPLOYEE_COLLECTOR_ROLES } }).select('_id').lean();
  const filter = {
    _id: { $in: unique.map((id) => new Types.ObjectId(id)) },
    method: 'CASH',
    collectedBy: { $in: employees.map((u) => u._id) },
    'handover.receivedAt': { $exists: false },
    ...branchScope(actor),
  };
  const open = await PaymentReceiptModel.find(filter).select('_id amount collectedBy number').lean();
  if (!open.length) throw new ConflictError('These entries are already received, or are not field cash.', 'NOTHING_TO_RECEIVE');
  const receivedAt = new Date();
  const cleanNote = note?.trim() || undefined;
  await PaymentReceiptModel.updateMany(
    { ...filter, _id: { $in: open.map((r) => r._id) } },
    { $set: { handover: { receivedAt, receivedBy: new Types.ObjectId(actor.sub), ...(cleanNote ? { note: cleanNote } : {}) } } },
  );

  const perCollector = new Map<string, { amount: number; count: number }>();
  for (const r of open) {
    const key = r.collectedBy.toString();
    const row = perCollector.get(key) ?? { amount: 0, count: 0 };
    row.amount = round2(row.amount + r.amount);
    row.count += 1;
    perCollector.set(key, row);
  }
  const amount = round2(open.reduce((sum, r) => sum + r.amount, 0));
  await logActivity({
    entityType: 'PAYMENT_RECEIPT', entityId: open[0]._id.toString(), user: actor,
    action: 'CASH_RECEIVED', module: 'finance', reason: cleanNote,
    newValue: { receipts: open.map((r) => r.number), amount },
  });
  for (const [userId, row] of perCollector) {
    void trigger('CASH_HANDOVER_RECEIVED', {
      recipient: { userId },
      variables: { amount: `₹${Math.round(row.amount).toLocaleString('en-IN')}`, count: String(row.count) },
    });
  }
  return { received: open.length, amount };
}
