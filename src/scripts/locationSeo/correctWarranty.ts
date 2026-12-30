// CityCalls' service warranty is 90 days (confirmed 30 December 2026). Older
// texts say 30: "30-day service warranty", or the two lines "30-Day" and
// "Warranty" under a page's heading. Other warranties (3 months, 5 years) and
// other "30 days" stay as they are.
const IN_A_SENTENCE = /\b30(?=[- ]days?\b[^.<>]{0,30}\bwarranty\b)/gi;

export function correctWarranty<T>(value: T): T {
  if (typeof value === 'string') return value.replace(IN_A_SENTENCE, '90') as T;
  if (Array.isArray(value)) return value.map(correctWarranty) as T;
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value; // dates, ids, numbers
  const next = Object.fromEntries(Object.entries(value).map(([key, field]) => [key, correctWarranty(field)]));
  if (typeof next.title === 'string' && /^warranty$/i.test(String(next.subtitle).trim())) next.title = next.title.replace(/^30(?=[- ]days?$)/i, '90');
  return next as T;
}

// The record's fields that change, for an update.
export const warrantyCorrections = (record: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(record)
      .map(([field, value]) => [field, correctWarranty(value)] as const)
      .filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(record[field]))
  );
