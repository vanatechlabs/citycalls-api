import { slugify } from './buildPage';

// A seeded page is refreshed only while nobody has edited it in admin: every
// admin change (even just the status) records who made it.
const SEED_ACTOR = 'System';

export const isUntouched = (page: { updatedBy?: { name?: string } }) => page.updatedBy?.name === SEED_ACTOR;

// Only the fields whose value differs, so an unchanged page keeps its
// "last modified" date in the sitemap.
export function changedFields<T extends object>(saved: object, next: T): Partial<T> {
  const current = saved as Record<string, unknown>;
  const plain = (value: unknown) => JSON.stringify(value ?? '');
  return Object.fromEntries(Object.entries(next).filter(([key, value]) => plain(current[key]) !== plain(value))) as Partial<T>;
}

// What was passed after "--": npm run seed:… -- --dry-run --city=noida
export function seedOptions(args = process.argv.slice(2)) {
  return {
    dryRun: args.includes('--dry-run'),
    status: args.includes('--draft') ? ('DRAFT' as const) : ('PUBLISHED' as const),
    option: (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]?.trim().toLowerCase(),
  };
}

// Whole words: "ac" is also inside "washing machine".
const words = (text: string) => ` ${slugify(text).replace(/-/g, ' ')} `;
export const hasWords = (text: string, filter?: string) => !filter || words(text).includes(words(filter));
