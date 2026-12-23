import { z } from 'zod';
import { HOME_BANNER_STATUSES } from './homeBanner.model';

// '' or null removes the link (the app then matches the banner title).
const serviceLinkSchema = z.preprocess(
  (value) => (value === '' ? null : value),
  z.string().regex(/^[a-f\d]{24}$/i, 'Pick a valid service').nullable().optional()
);

const imagePathSchema = z.string().trim().min(1).max(2048).refine(
  (value) => value.startsWith('/uploads/') || /^https?:\/\//i.test(value),
  'Image must be an uploaded file path or an http(s) URL'
);

const homeBannerFields = {
  tagLine: z.string().trim().min(1).max(60),
  titleLine1: z.string().trim().min(1).max(60),
  titleLine2: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(200),
  // Required only while the button is shown (see requireButtonText).
  buttonText: z.string().trim().max(40).default(''),
  showButton: z.boolean().default(true),
  image: imagePathSchema.optional(),
  altText: z.string().trim().max(160).optional(),
  serviceId: serviceLinkSchema,
  sortOrder: z.coerce.number().int().min(0).default(0),
  status: z.enum(HOME_BANNER_STATUSES).default('ACTIVE'),
};

const BUTTON_TEXT_NEEDED = {
  message: 'Button text is required while the button is shown',
  path: ['buttonText'],
};

export const createHomeBannerSchema = z.object(homeBannerFields).strict()
  .refine((value) => !value.showButton || value.buttonText.length > 0, BUTTON_TEXT_NEEDED);

export const updateHomeBannerSchema = z.object({
  tagLine: homeBannerFields.tagLine.optional(),
  titleLine1: homeBannerFields.titleLine1.optional(),
  titleLine2: homeBannerFields.titleLine2.optional(),
  description: homeBannerFields.description.optional(),
  buttonText: z.string().trim().max(40).optional(),
  showButton: z.boolean().optional(),
  image: imagePathSchema.optional(),
  altText: z.string().trim().max(160).optional(),
  serviceId: serviceLinkSchema,
  sortOrder: z.coerce.number().int().min(0).optional(),
  status: z.enum(HOME_BANNER_STATUSES).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: 'At least one field must be supplied',
})
  // Clearing the text only works together with hiding the button.
  .refine((value) => value.buttonText !== '' || value.showButton === false, BUTTON_TEXT_NEEDED);

export const listHomeBannersQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(HOME_BANNER_STATUSES).optional(),
}).strict();

// Show or hide the button on every banner of this page at once.
export const setHomeBannerButtonsSchema = z.object({
  showButton: z.boolean(),
}).strict();
