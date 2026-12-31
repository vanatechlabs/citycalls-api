import { z } from 'zod';

// The words at the top of the customer home page, as the admin styled them.
// The app draws them as plain text: no HTML, and only fonts it ships with.

export const HOME_FONTS = ['default', 'poppins', 'playfair', 'baloo', 'jakarta'] as const;
export const HOME_TEXT_WEIGHTS = [400, 500, 600, 700, 800] as const;
export const HOME_TEXT_ALIGNS = ['left', 'center', 'right'] as const;
export const HOME_TEXT_PLACES = ['aboveSearch', 'belowSearch', 'belowBanner'] as const;
/** What the released apps show when nothing was saved (customer-mobile store_defaults.dart). */
export const BUILT_IN_HEADLINE = 'Experts at your door';

const color = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1A2B3C').transform((value) => value.toUpperCase());
const colorWithAlpha = z.string().trim().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/, 'Use a colour like #1A2B3C').transform((value) => value.toUpperCase());

export const plainText = (max: number) => z.string()
  // One line each: the header has no room for more, and it shrinks to fit.
  .transform((value) => value.replace(/[\s\u0000-\u001F\u007F]+/g, ' ').trim())
  .pipe(z.string().max(max, `Use at most ${max} characters`).regex(/^[^<>]*$/, 'Plain text only, without < or >'));

const styledText = (max: number, base: { visible: boolean; size: number; weight: (typeof HOME_TEXT_WEIGHTS)[number]; letterSpacing: number }) => z.object({
  visible: z.boolean().default(base.visible),
  text: plainText(max).default(''),
  font: z.enum(HOME_FONTS).default('default'),
  size: z.number().min(10).max(40).default(base.size),
  weight: z.union(HOME_TEXT_WEIGHTS.map((weight) => z.literal(weight))).default(base.weight),
  // null = the theme's own header text colour, so it stays readable on every festival look.
  color: color.nullable().default(null),
  align: z.enum(HOME_TEXT_ALIGNS).default('left'),
  background: colorWithAlpha.nullable().default(null),
  paddingV: z.number().min(0).max(32).default(0),
  paddingH: z.number().min(0).max(32).default(0),
  letterSpacing: z.number().min(-1).max(4).default(base.letterSpacing),
}).strict().refine((line) => !line.visible || line.text.length > 0, { message: 'Write the text, or switch it off', path: ['text'] });

export const homeTextSchema = z.object({
  headline: styledText(60, { visible: true, size: 25, weight: 800, letterSpacing: -0.6 }),
  supporting: styledText(120, { visible: false, size: 14, weight: 500, letterSpacing: 0 }).prefault({}),
  placement: z.enum(HOME_TEXT_PLACES).default('aboveSearch'),
}).strict();
export type HomeText = z.infer<typeof homeTextSchema>;

export const categoryLayoutSchema = z.object({
  columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(4),
  style: z.enum(['card', 'circle']).default('card'),
}).strict();
export type CategoryLayout = z.infer<typeof categoryLayoutSchema>;
/** The grid the released apps draw. */
export const DEFAULT_CATEGORY_LAYOUT: CategoryLayout = { columns: 4, style: 'card' };

interface SavedTab { id?: unknown; headline?: unknown }

/**
 * Apps from before homeText read the headline from the All tab. It is edited
 * in one place (homeText) and copied there on the way out, so both agree.
 * They can't hide it: a hidden headline still shows on those versions.
 */
export function tabsWithHeadline(tabs: unknown[], homeText?: HomeText | null): unknown[] {
  const text = homeText?.headline?.text;
  if (!text) return tabs;
  if (!(tabs as SavedTab[]).some((tab) => tab?.id === 'all')) return [{ id: 'all', label: 'All', kind: 'all', headline: text, sections: [] }, ...tabs];
  return (tabs as SavedTab[]).map((tab) => (tab?.id === 'all' ? { ...tab, headline: text } : tab));
}
