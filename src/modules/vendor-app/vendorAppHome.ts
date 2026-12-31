import { z } from 'zod';
import { plainText } from '../customer-app/storefront/homeText';

// The sections of the vendor app's home screen: their order, headings and
// which ones the office hides (Vendor App → App Settings).

/** In the order the released app shows them, then the ones newer apps add. */
export const VENDOR_HOME_SECTIONS = ['upcoming', 'location', 'banners', 'performance', 'payouts', 'help'] as const;
export type VendorHomeSection = (typeof VENDOR_HOME_SECTIONS)[number];

/** Holds the jobs waiting for an answer, a visit or a bill: hiding it would leave customers waiting. */
export const PROTECTED_HOME_SECTIONS: readonly VendorHomeSection[] = ['upcoming'];

export interface VendorHome {
  order: VendorHomeSection[];
  hidden: VendorHomeSection[];
  titles: Partial<Record<VendorHomeSection, string>>;
}

const section = z.enum(VENDOR_HOME_SECTIONS);
const once = (keys: string[]) => new Set(keys).size === keys.length;

export const vendorHomeSchema = z.object({
  order: z.array(section).refine(once, 'A section is listed twice').optional(),
  hidden: z.array(section).refine(once, 'A section is listed twice')
    .refine((hidden) => !hidden.some((key) => PROTECTED_HOME_SECTIONS.includes(key)), 'The jobs section can’t be hidden: technicians would miss jobs that need an answer').optional(),
  // An empty heading = the app's own.
  titles: z.partialRecord(section, plainText(40)).optional(),
}).strict();
export type VendorHomeInput = z.infer<typeof vendorHomeSchema>;

/** What was saved, made complete: every section once, and the jobs never hidden. */
export function vendorHome(saved?: Partial<VendorHome> | null): VendorHome {
  const known = (keys: unknown): VendorHomeSection[] => (Array.isArray(keys) ? VENDOR_HOME_SECTIONS.filter((key) => keys.includes(key)) : []);
  const order = [...new Set(saved?.order ?? [])].filter((key) => VENDOR_HOME_SECTIONS.includes(key));
  return {
    order: [...order, ...VENDOR_HOME_SECTIONS.filter((key) => !order.includes(key))],
    hidden: known(saved?.hidden).filter((key) => !PROTECTED_HOME_SECTIONS.includes(key)),
    titles: Object.fromEntries(VENDOR_HOME_SECTIONS.flatMap((key) => (saved?.titles?.[key] ? [[key, saved.titles[key]]] : []))),
  };
}
