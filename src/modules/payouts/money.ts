// How money is stored and rounded in vendor settlements.
//
// Amounts are plain numbers in rupees with at most two decimals (paise), the
// way invoices and receipts already store them. The rule:
//  1. Every stored figure is rounded to the paisa on its own, half away from
//     zero, so -2.345 becomes -2.35 just as 2.345 becomes 2.35.
//  2. Commission is worked out and rounded job by job. A total is always the
//     sum of rounded figures, never a fresh percentage of the sum, so the
//     lines on screen add up to the total to the paisa.
//  3. Nothing is rounded to whole rupees except the customer's own bill,
//     which already is.
export function roundMoney(value: number): number {
  // The tiny nudge undoes binary dust such as 1.005 * 100 = 100.49999999999999.
  const rounded = Math.round((Math.abs(value) + 1e-9) * 100) / 100;
  return rounded === 0 ? 0 : Math.sign(value) * rounded;
}

export const sumMoney = (values: number[]): number => roundMoney(values.reduce((total, value) => total + value, 0));

export const sameMoney = (a: number, b: number): boolean => Math.abs(roundMoney(a) - roundMoney(b)) < 0.005;

/** What a vendor earns on an amount once our commission is taken off. */
export const vendorShare = (amount: number, commissionRate: number): number =>
  roundMoney(amount - roundMoney((amount * commissionRate) / 100));

/** "₹1,250.50", paise only when there are any. Used in messages people read. */
export function rupeeText(value: number): string {
  const text = Math.abs(value).toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 });
  return `${value < 0 ? '-' : ''}₹${text}`;
}
