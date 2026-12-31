import { z } from 'zod';
import { plainText } from '../customer-app/storefront/homeText';
import { actionSchema } from '../customer-app/storefront/storefront.validation';
import { TEXT_APPS } from './appTexts.registry';
import { TIP_IMAGE_POSITIONS, TIP_LAYOUTS, TIP_MODES, TIP_ORDERS, tipStyleSchema } from './tipStyle';

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const tabId = z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9][A-Za-z0-9_:-]*$/, 'Pick a tab from the list');

const NEEDS_VALUE: Record<string, string> = {
  tab: 'Pick the tab to open', category: 'Pick the category to open', service: 'Pick the service to open', search: 'Write what to search for',
};

/** The button on a tip: its text and one of the taps the app's storefront knows. */
const buttonSchema = z.object({
  text: plainText(24).pipe(z.string().min(1, 'Write the text on the button')),
  action: actionSchema.superRefine((action, ctx) => {
    if (action.type === 'none') ctx.addIssue({ code: 'custom', message: 'Pick what the button opens', path: ['type'] });
    else if (NEEDS_VALUE[action.type] && !action.value) ctx.addIssue({ code: 'custom', message: NEEDS_VALUE[action.type], path: ['value'] });
  }),
}).strict();

/** Checked against our own uploads by assertOwnImages. */
export const tipImageSchema = z.string().trim().max(500).transform((value) => value || null).nullable();

const tipFields = {
  tag: plainText(24),
  title: plainText(60).pipe(z.string().min(2, 'Write a heading for the tip')),
  body: plainText(160),
  image: tipImageSchema,
  imagePosition: z.enum(TIP_IMAGE_POSITIONS),
  layout: z.enum(TIP_LAYOUTS),
  // One of the two at most: a saved theme, or colours for this card only.
  themeId: objectId.nullable(),
  style: tipStyleSchema.nullable(),
  button: buttonSchema.nullable(),
  tabs: z.array(tabId).max(12).transform((tabs) => [...new Set(tabs)]),
  active: z.boolean(),
  startsAt: z.coerce.date().nullable(),
  endsAt: z.coerce.date().nullable(),
};
const optional = Object.fromEntries(Object.entries(tipFields).map(([key, schema]) => [key, schema.optional()])) as { [K in keyof typeof tipFields]: z.ZodOptional<(typeof tipFields)[K]> };
const oneLook = (tip: { themeId?: string | null; style?: unknown }) => !(tip.themeId && tip.style);
const oneLookMessage = { message: 'Pick a theme or own colours, not both', path: ['style'] };

export const createTipSchema = z.object({ ...optional, title: tipFields.title }).strict().refine(oneLook, oneLookMessage);
export const updateTipSchema = z.object(optional).strict().refine(oneLook, oneLookMessage)
  .refine((tip) => Object.keys(tip).length > 0, 'Nothing to save');
export type TipInput = z.infer<typeof updateTipSchema>;

export const reorderTipsSchema = z.object({ ids: z.array(objectId).min(1).max(200) }).strict()
  .refine((body) => new Set(body.ids).size === body.ids.length, { message: 'A tip is listed twice', path: ['ids'] });

export const tipSettingsSchema = z.object({
  mode: z.enum(TIP_MODES).optional(),
  order: z.enum(TIP_ORDERS).optional(),
  title: plainText(40).pipe(z.string().min(1, 'Write a heading')).optional(),
  autoplay: z.boolean().optional(),
}).strict();
export type TipSettingsInput = z.infer<typeof tipSettingsSchema>;

const themeName = plainText(40).pipe(z.string().min(2, 'Give the theme a name'));
export const createTipThemeSchema = z.object({ name: themeName, style: tipStyleSchema }).strict();
export const updateTipThemeSchema = z.object({ name: themeName.optional(), style: tipStyleSchema.optional() }).strict();

export const textsQuerySchema = z.object({ app: z.enum(TEXT_APPS, 'Pick the customer app or the vendor app') });
// Lengths differ per text, so they are checked in the service. null = back to the app's own text.
export const saveTextsSchema = z.object({
  texts: z.record(z.string().max(60), z.string().max(4000).nullable()).refine((texts) => Object.keys(texts).length > 0, 'Nothing to save'),
}).strict();
