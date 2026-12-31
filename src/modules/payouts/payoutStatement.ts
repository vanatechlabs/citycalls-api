import { NotFoundError } from '../../lib/errors';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { VendorModel } from '../vendors/vendors.model';
import { VendorInvoiceModel, VendorPayoutModel } from '../vendors/vendorFinance.model';
import { roundMoney, sumMoney } from './money';

export interface StatementLine {
  date: Date;
  kind: 'JOB' | 'ADJUSTMENT' | 'PAYMENT';
  number: string;
  text: string;
  /** Money we owe the vendor for this line. Negative = taken off. */
  earned: number;
  /** Money that reached the vendor. */
  paid: number;
  /** What we owe after this line. */
  balance: number;
}

const ADJUSTMENT_TEXT = { BONUS: 'Bonus', DEDUCTION: 'Deduction', CORRECTION: 'Correction', REFUND: 'Refund to the customer', REOPEN: 'Repeat visit' } as const;

/**
 * A vendor's account between two India dates, like a bank passbook: approved
 * work adds to what we owe, payments take it down. Work still waiting for
 * approval is shown apart, it isn't owed yet.
 */
export async function vendorStatement(vendorId: string, from: Date, end: Date) {
  const vendor = await VendorModel.findById(vendorId).select('companyName').lean();
  if (!vendor) throw new NotFoundError('Vendor not found');
  const [invoices, payouts] = await Promise.all([
    VendorInvoiceModel.find({ vendorId, status: { $ne: 'DISPUTED' }, createdAt: { $lt: end } }).select('number kind amount status hold serviceRequestIds adjustment createdAt').sort({ createdAt: 1 }).lean(),
    VendorPayoutModel.find({ vendorId, status: 'PAID', paidAt: { $lt: end } }).select('number amount reference paidAt').sort({ paidAt: 1 }).lean(),
  ]);
  const owed = invoices.filter((row) => row.status !== 'PENDING' && !(row.adjustment?.type === 'REOPEN'));
  const waiting = invoices.filter((row) => row.status === 'PENDING');
  const jobs = await ServiceRequestModel.find({ _id: { $in: invoices.flatMap((row) => row.serviceRequestIds) } }).select('number').lean();
  const jobNumber = new Map(jobs.map((job) => [String(job._id), job.number]));

  const all: Omit<StatementLine, 'balance'>[] = [
    ...owed.map((row) => ({
      date: row.createdAt, kind: row.adjustment ? 'ADJUSTMENT' as const : 'JOB' as const, number: row.number, earned: row.amount, paid: 0,
      text: row.adjustment ? `${ADJUSTMENT_TEXT[row.adjustment.type]}: ${row.adjustment.reason}` : `Job ${row.serviceRequestIds.map((value) => jobNumber.get(String(value)) ?? '').filter(Boolean).join(', ')}`,
    })),
    ...payouts.map((row) => ({ date: row.paidAt!, kind: 'PAYMENT' as const, number: row.number, text: `Paid to your bank${row.reference ? ` (${row.reference})` : ''}`, earned: 0, paid: row.amount })),
  ].sort((a, b) => a.date.getTime() - b.date.getTime());

  const before = all.filter((line) => line.date < from);
  const openingBalance = roundMoney(sumMoney(before.map((line) => line.earned)) - sumMoney(before.map((line) => line.paid)));
  let balance = openingBalance;
  const lines: StatementLine[] = all.filter((line) => line.date >= from).map((line) => {
    balance = roundMoney(balance + line.earned - line.paid);
    return { ...line, balance };
  });
  return {
    vendor: { id: vendorId, name: vendor.companyName }, from, to: new Date(end.getTime() - 1), openingBalance, lines,
    earned: sumMoney(lines.map((line) => line.earned)), paid: sumMoney(lines.map((line) => line.paid)), closingBalance: balance,
    waitingForApproval: { count: waiting.length, amount: sumMoney(waiting.map((row) => row.amount)) },
  };
}
