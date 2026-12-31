import { z } from 'zod';
import { ALL_KYC_ITEMS, KYC_STATUSES } from '../vendors/vendors.model';
import { sceneClipSchema } from '../customer-app/storefront/storefront.validation';
import { themeGraphicsSchema } from '../customer-app/storefront/themeGraphics';
import { plainText } from '../customer-app/storefront/homeText';
import { TIP_IMAGE_POSITIONS, TIP_LAYOUTS, tipStyleSchema } from '../app-content/tipStyle';
import { VENDOR_ACTION_TYPES, VENDOR_GRAPHICS_MODES } from './vendorApp.model';
import { vendorHomeSchema } from './vendorAppHome';

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const geoSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  // When the phone took this fix (newer apps send it). Lets the office see
  // the fix's real age instead of the time it reached the server.
  recordedAt: z.string().datetime({ offset: true }).optional(),
  accuracy: z.number().min(0).max(100000).optional(),
}).refine((g) => !(g.lat === 0 && g.lng === 0), 'Location is not set');

export const setKycSchema = z.object({
  item: z.enum(ALL_KYC_ITEMS),
  status: z.enum(KYC_STATUSES),
  note: z.string().trim().max(300).optional(),
});

export const kycQueueQuerySchema = z.object({
  status: z.enum(['ACTION', 'VERIFIED', 'ALL']).default('ACTION'),
  q: z.string().trim().max(80).optional(),
});

export const liveQuerySchema = z.object({
  branchId: objectId.optional(),
});

export const suggestionsQuerySchema = z.object({
  branchId: objectId.optional(),
});

const bannerButtonSchema = z.object({
  text: plainText(24).pipe(z.string().min(1, 'Write the text on the button')),
  action: z.object({ type: z.enum(VENDOR_ACTION_TYPES), value: z.string().trim().max(300).optional() }).strict()
    .refine((action) => action.type !== 'url' || /^https:\/\//.test(action.value ?? ''), { message: 'Links must start with https://', path: ['value'] }),
}).strict();

const bannerSchema = z.object({
  tag: plainText(24).default(''),
  title: plainText(60).pipe(z.string().min(2, 'Banner needs a title')),
  body: plainText(160).default(''),
  imageUrl: z.string().trim().url('Image link must start with https://').max(500).optional().or(z.literal('').transform(() => undefined)),
  active: z.boolean().default(true),
  order: z.number().int().min(0).max(99).optional(),
  // null = no theme, own colours or button.
  themeId: objectId.nullish(),
  style: tipStyleSchema.nullish(),
  layout: z.enum(TIP_LAYOUTS).optional(),
  imagePosition: z.enum(TIP_IMAGE_POSITIONS).optional(),
  button: bannerButtonSchema.nullish(),
}).refine((banner) => !(banner.themeId && banner.style), { message: 'Pick a theme or own colours, not both', path: ['style'] });

export const updateConfigSchema = z.object({
  acceptMinutes: z.number().int().min(1).max(1440).nullable().optional(),
  supportPhone: z.string().trim().regex(/^(\+91)?[6-9]\d{9}$|^$/, 'Enter a 10-digit number').optional(),
  supportWhatsapp: z.string().trim().regex(/^(\+91)?[6-9]\d{9}$|^$/, 'Enter a 10-digit number').optional(),
  signupsOpen: z.boolean().optional(),
  banners: z.array(bannerSchema).max(8).optional(),
  themeMode: z.enum(['SAME_AS_CUSTOMER', 'PICK', 'OFF']).optional(),
  themeKeys: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  graphicsMode: z.enum(VENDOR_GRAPHICS_MODES).optional(),
  graphics: themeGraphicsSchema.optional(),
  graphicsClips: z.array(sceneClipSchema.extend({ key: z.string().trim().min(1).max(80) })).max(50).optional(),
  home: vendorHomeSchema.optional(),
});

export const bulkApproveSchema = z.object({
  ids: z.array(objectId).min(1, 'Pick at least one invoice').max(100),
});
