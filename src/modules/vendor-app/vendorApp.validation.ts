import { z } from 'zod';
import { KYC_ITEMS, KYC_STATUSES } from '../vendors/vendors.model';
import { sceneClipSchema } from '../customer-app/storefront/storefront.validation';
import { themeGraphicsSchema } from '../customer-app/storefront/themeGraphics';
import { VENDOR_GRAPHICS_MODES, VENDOR_SIGNUP_STATUSES } from './vendorApp.model';

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const mobile = z.string().trim().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number');
const pin = z.string().trim().regex(/^[1-9]\d{5}$/, 'Enter a 6-digit PIN code');

export const geoSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  // When the phone took this fix (newer apps send it). Lets the office see
  // the fix's real age instead of the time it reached the server.
  recordedAt: z.string().datetime({ offset: true }).optional(),
  accuracy: z.number().min(0).max(100000).optional(),
}).refine((g) => !(g.lat === 0 && g.lng === 0), 'Location is not set');

export const vendorSignupSchema = z.object({
  companyName: z.string().trim().min(2, 'Enter the business name').max(120),
  contactName: z.string().trim().min(2, 'Enter your name').max(80),
  mobile,
  email: z.string().trim().email('Enter a valid email').max(120).optional().or(z.literal('').transform(() => undefined)),
  city: z.string().trim().min(2, 'Enter your city').max(60),
  pinCodes: z.array(pin).min(1, 'Add at least one PIN code you serve').max(50),
  skills: z.array(z.string().trim().min(2).max(40)).min(1, 'Add at least one service you do').max(20),
  teamSize: z.coerce.number().int().min(1).max(500).optional(),
  gst: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'GST number looks wrong').optional().or(z.literal('').transform(() => undefined)),
  pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'PAN looks wrong').optional().or(z.literal('').transform(() => undefined)),
  note: z.string().trim().max(500).optional(),
  website: z.string().max(200).optional(),
});

export const listSignupsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(VENDOR_SIGNUP_STATUSES).optional(),
  q: z.string().trim().max(80).optional(),
});

export const approveSignupSchema = z.object({
  commissionRate: z.coerce.number().min(0).max(100).optional(),
  note: z.string().trim().max(300).optional(),
});

export const rejectSignupSchema = z.object({
  note: z.string().trim().min(3, 'Say why, so the team can tell the applicant').max(300),
});

export const setKycSchema = z.object({
  item: z.enum(KYC_ITEMS),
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

const bannerSchema = z.object({
  tag: z.string().trim().max(24).default(''),
  title: z.string().trim().min(2, 'Banner needs a title').max(60),
  body: z.string().trim().max(140).default(''),
  imageUrl: z.string().trim().url('Image link must start with https://').max(500).optional().or(z.literal('').transform(() => undefined)),
  active: z.boolean().default(true),
  order: z.number().int().min(0).max(99).optional(),
});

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
});

export const bulkApproveSchema = z.object({
  ids: z.array(objectId).min(1, 'Pick at least one invoice').max(100),
});
