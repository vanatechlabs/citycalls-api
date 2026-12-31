import { ConflictError } from '../../lib/errors';
import { indiaDay } from '../../lib/indiaDate';
import { buildXlsx, indiaExcelDate, XlsxCell, XlsxColumn } from '../../lib/xlsxBuilder';
import { MAX_EXPORT_ROWS } from '../import-export/export.service';
import { VendorModel } from '../vendors/vendors.model';
import { maskAccount } from '../onboarding/partnerIdentity';
import { calculationsFor, listPayouts, PayoutFilters, PayoutState } from './payouts.service';

const STATE_TEXT: Record<PayoutState, string> = {
  PENDING: 'To approve', APPROVED: 'Approved', PROCESSING: 'Sent to the bank', PAID: 'Paid', FAILED: 'Failed', ON_HOLD: 'On hold', REJECTED: 'Rejected',
};
const TYPE_TEXT = { JOBS: 'Vendor invoice', ADJUSTMENT: 'Waiting adjustment', PAYOUT: 'Payout' } as const;

const COLUMNS: (string | XlsxColumn)[] = [
  'Number', 'Type', 'Vendor',
  { header: 'Status', colors: { Paid: ['DCFCE7', '166534'], Failed: ['FEE2E2', '991B1B'], 'On hold': ['FEF3C7', '92400E'], 'To approve': ['E0F2FE', '075985'] } },
  { header: 'Jobs', wrap: true, width: 30 }, 'Business category', 'Job amount', 'Taxes in it', 'Commission %', 'Commission', 'Vendor share', 'Cash kept by vendor',
  'Bonuses', 'Deductions', 'Refunds', 'Corrections', 'Net to vendor', 'Bank reference', 'Paid on', 'Account holder', 'Account number', 'IFSC', { header: 'Note', wrap: true, width: 36 }, 'Made on',
];

/**
 * Text typed by other people (a vendor's name, a reason) must never run as a
 * formula when the file is opened or saved as CSV: a leading ' keeps it text.
 */
export const safeCell = (value: XlsxCell): XlsxCell => (typeof value === 'string' && /^\s*[=+\-@\t\r]/.test(value) ? `'${value}` : value);

export async function exportPayouts(filters: PayoutFilters, fullAccounts: boolean): Promise<{ filename: string; body: Buffer; rows: number }> {
  const { items, meta } = await listPayouts(filters, 1, MAX_EXPORT_ROWS);
  if (meta.total > MAX_EXPORT_ROWS) throw new ConflictError(`That is ${meta.total} rows; one file can hold ${MAX_EXPORT_ROWS}. Pick a shorter period or one vendor.`, 'EXPORT_TOO_LARGE');
  const [figures, vendors] = await Promise.all([
    calculationsFor(items),
    VendorModel.find({ _id: { $in: items.map((row) => row.vendor.id) } }).select('bankDetails').lean(),
  ]);
  const bank = new Map(vendors.map((vendor) => [String(vendor._id), vendor.bankDetails]));
  const rows = items.map((row): XlsxCell[] => {
    const calc = figures.get(row.id)!;
    const account = bank.get(row.vendor.id);
    return [
      row.number, TYPE_TEXT[row.type], row.vendor.name, STATE_TEXT[row.state], row.jobNumbers.join(', '), row.businessCategories.join(', '),
      calc.jobAmount, calc.taxes, calc.commissionRate, calc.commissionAmount, calc.vendorBase, calc.cashKept,
      calc.bonuses, calc.deductions, calc.refunds, calc.corrections, row.amount, row.reference, indiaExcelDate(row.paidAt),
      account?.accountHolderName, fullAccounts ? account?.accountNumber : maskAccount(account?.accountNumber), account?.ifsc, row.reason, indiaExcelDate(row.createdAt),
    ].map(safeCell);
  });
  const period = filters.from || filters.to ? `${filters.from ?? 'start'} to ${filters.to ?? 'today'}` : 'All dates';
  const body = await buildXlsx(COLUMNS, rows, { title: 'Vendor payouts', subtitle: [filters.state && STATE_TEXT[filters.state], period, fullAccounts ? 'Full account numbers: keep this file private' : ''].filter(Boolean).join(', ') });
  return { filename: `vendor-payouts_${indiaDay(new Date())}.xlsx`, body, rows: rows.length };
}
