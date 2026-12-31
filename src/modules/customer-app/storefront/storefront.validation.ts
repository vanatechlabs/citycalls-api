import { z } from 'zod';
import { MAX_THEME_ITEMS, STORE_EFFECTS, STORE_ITEM_MOTIONS, STORE_ITEM_SIZES, STORE_ITEM_SPOTS, STORE_THEME_BASES, STORE_THEME_COLOR_KEYS } from './storefront.model';
import { themeGraphicsSchema } from './themeGraphics';
import { categoryLayoutSchema, homeTextSchema } from './homeText';

const hex = z.string().trim().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/, 'Use a colour like #1A2B3C');
const text = (max: number) => z.string().trim().max(max);
const slug = z.string().trim().toLowerCase().min(2).max(40).regex(/^[a-z0-9][a-z0-9_-]*$/, 'Use lowercase letters, numbers, - or _');
// Images come from the shared upload flow (Cloudinary/local) or app assets.
export const imageRef = z.string().trim().max(500).refine((value) => /^(https?:\/\/|\/|assets\/)/.test(value), 'Upload an image first');

export const STORE_ACTION_TYPES = ['none', 'tab', 'category', 'service', 'browse', 'search', 'bookings', 'support', 'url'] as const;
export const STORE_SECTION_TYPES = [
  'hero', 'promoChips', 'offerTiles', 'spotlight', 'serviceRail', 'topPicks', 'recentlyViewed',
  'featured', 'categoryGrid', 'stores', 'adCarousel', 'offers', 'serviceGrid', 'footer',
] as const;

export const actionSchema = z
  .object({ type: z.enum(STORE_ACTION_TYPES), value: text(300).optional() })
  .refine((action) => action.type !== 'url' || /^https:\/\//.test(action.value ?? ''), { message: 'Links must start with https://', path: ['value'] });

const itemSchema = z.object({
  eyebrow: text(40).optional(),
  title: text(80).optional(),
  subtitle: text(160).optional(),
  badge: text(30).optional(),
  cta: text(30).optional(),
  image: imageRef.optional(),
  icon: text(40).optional(),
  color: hex.optional(),
  action: actionSchema.optional(),
});

const sectionSchema = z.object({
  type: z.enum(STORE_SECTION_TYPES),
  title: text(80).optional(),
  subtitle: text(160).optional(),
  items: z.array(itemSchema).max(24).optional(),
  // Section title per festival theme, e.g. { christmas: "The Season's Best" }.
  themedTitles: z.record(slug, text(80)).optional(),
  // Only show during these themes (festival spotlights).
  onlyThemes: z.array(slug).max(30).optional(),
  props: z.record(z.string().max(40), z.union([z.string().max(300), z.number(), z.boolean()])).optional(),
});

const tabSchema = z.object({
  id: slug,
  label: text(24).min(1),
  icon: text(40).optional(),
  kind: z.enum(['all', 'brand', 'category']).default('brand'),
  themeId: slug.optional(),
  headline: text(60).optional(),
  chip: text(30).optional(),
  badge: text(12).optional(),
  keywords: z.array(text(40)).max(12).optional(),
  categoryId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
  // Hide a built-in tab without deleting what the admin wrote for it.
  hidden: z.boolean().optional(),
  // Empty means "keep the app's built-in sections for this tab".
  sections: z.array(sectionSchema).max(30).default([]),
});

export const updateStorefrontConfigSchema = z
  .object({
    tabs: z.array(tabSchema).max(12).optional(),
    searchHints: z.array(text(60).min(1)).max(20).optional(),
    navBubble: itemSchema.nullable().optional(),
    autoCategoryTabs: z.boolean().optional(),
    checkout: z.object({ onlinePayment: z.boolean(), payAfterService: z.boolean() })
      .refine((checkout) => checkout.onlinePayment || checkout.payAfterService, 'Keep at least one way to pay')
      .optional(),
    // null = back to the app's own look.
    homeText: homeTextSchema.nullable().optional(),
    categoryLayout: categoryLayoutSchema.nullable().optional(),
    allTabCategories: z.boolean().optional(),
    // Optimistic lock: the version the editor loaded.
    version: z.number().int().positive(),
  })
  .refine((config) => !config.tabs || new Set(config.tabs.map((tab) => tab.id)).size === config.tabs.length, { message: 'Each tab needs a different id', path: ['tabs'] })
  .refine((config) => !config.tabs?.some((tab) => tab.id === 'all' && tab.hidden), { message: 'The All tab cannot be hidden', path: ['tabs'] });

const colorsSchema = z.object(Object.fromEntries(STORE_THEME_COLOR_KEYS.map((key) => [key, hex.optional()])) as Record<(typeof STORE_THEME_COLOR_KEYS)[number], z.ZodOptional<typeof hex>>);

const themeItemSchema = z.object({
  image: imageRef,
  spot: z.enum(STORE_ITEM_SPOTS).default('stage'),
  motion: z.enum(STORE_ITEM_MOTIONS).default('float'),
  size: z.enum(STORE_ITEM_SIZES).default('md'),
});

// The 3D look as phones get it. Phones never draw the scene themselves: the
// admin films it into a short looping picture when the look is saved.
export const sceneClipSchema = z.object({
  image: imageRef,
  // What the clip was made from, so the admin knows when to film it again.
  look: z.string().max(80),
  // Colour matrix (5 × 4, as Flutter's ColorFilter.matrix) for the header photos.
  tint: z.array(z.number().min(-1000).max(1000)).length(20).optional(),
});

const themeFields = {
  key: slug,
  name: text(60).min(2),
  base: z.enum(STORE_THEME_BASES).default('classic'),
  header: z.array(hex).max(4).default([]),
  colors: colorsSchema.default({}),
  eyebrow: text(60).optional(),
  effects: z.array(z.enum(STORE_EFFECTS)).max(STORE_EFFECTS.length).default([]),
  items: z.array(themeItemSchema).max(MAX_THEME_ITEMS, `At most ${MAX_THEME_ITEMS} items`).default([]),
  graphics: themeGraphicsSchema.optional(),
  graphicsClip: sceneClipSchema.optional(),
  festive: z.boolean().default(false),
  isDefault: z.boolean().default(false),
  active: z.boolean().default(true),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
  priority: z.number().int().min(0).max(100).default(0),
};

function scheduleIsValid(theme: { startsAt?: Date | null; endsAt?: Date | null; isDefault?: boolean }) {
  if (Boolean(theme.startsAt) !== Boolean(theme.endsAt)) return false;
  return !theme.startsAt || !theme.endsAt || theme.endsAt > theme.startsAt;
}
const scheduleMessage = { message: 'Pick both a start and an end, with the end after the start', path: ['endsAt'] };
const defaultMessage = { message: 'The everyday theme runs all year, so it cannot have a schedule', path: ['isDefault'] };

export const createThemeSchema = z
  .object(themeFields)
  .refine(scheduleIsValid, scheduleMessage)
  .refine((theme) => !(theme.isDefault && theme.startsAt), defaultMessage);


const withoutDefault = (schema: z.ZodTypeAny) => (schema instanceof z.ZodDefault ? (schema.unwrap() as z.ZodTypeAny) : schema);

export const updateThemeSchema = z
  .object(Object.fromEntries(Object.entries(themeFields).map(([key, schema]) => [key, withoutDefault(schema).optional()])) as { [K in keyof typeof themeFields]: z.ZodOptional<(typeof themeFields)[K]> })
  .refine(scheduleIsValid, scheduleMessage)
  .refine((theme) => !(theme.isDefault && theme.startsAt), defaultMessage);

export const listThemesQuerySchema = z.object({
  status: z.enum(['live', 'scheduled', 'ended', 'inactive', 'all']).default('all'),
});
