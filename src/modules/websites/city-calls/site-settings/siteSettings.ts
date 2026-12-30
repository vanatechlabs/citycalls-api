import { Schema, model } from 'mongoose';
import { z } from 'zod';
import { ActorSnapshot, actorSnapshotSchema } from '../../../../lib/actor';

// Admin Section → Settings → Website look. Site-wide switches for the public
// CityCalls website.

export const siteSettingsSchema = z.object({
  // ON: the solid black navbar on every page. OFF: the navbar is see-through
  // over pages that open with a photo banner (and turns to glass on scroll).
  solidNavbar: z.boolean(),
  // The rating and number of reviews on CityCalls' Google profile, shown on
  // the location pages. 0 reviews: not shown.
  googleRating: z.number().min(1).max(5).multipleOf(0.1),
  googleReviewCount: z.number().int().min(0).max(1_000_000),
}).strict();

// Each card in admin saves its own settings; the others stay as they are.
export const siteSettingsUpdateSchema = siteSettingsSchema.partial().refine((data) => Object.keys(data).length > 0, 'Nothing to save');

export type SiteSettings = z.infer<typeof siteSettingsSchema>;

export const DEFAULT_SITE_SETTINGS: SiteSettings = { solidNavbar: false, googleRating: 4.9, googleReviewCount: 229 };

interface SettingsDoc extends SiteSettings {
  _id: string;
  updatedBy?: ActorSnapshot;
  updatedAt?: Date;
}

const settingsSchema = new Schema<SettingsDoc>(
  {
    _id: { type: String, required: true },
    solidNavbar: { type: Boolean, default: DEFAULT_SITE_SETTINGS.solidNavbar },
    googleRating: { type: Number, default: DEFAULT_SITE_SETTINGS.googleRating },
    googleReviewCount: { type: Number, default: DEFAULT_SITE_SETTINGS.googleReviewCount },
    updatedBy: { type: actorSnapshotSchema },
  },
  { timestamps: true }
);
const SettingsModel = model<SettingsDoc>('CityCallsSiteSettings', settingsSchema, 'cityCallsSiteSettings');

const SETTINGS_ID = 'default';

export async function getSiteSettings(): Promise<SiteSettings & { updatedBy?: ActorSnapshot; updatedAt?: Date }> {
  const doc = await SettingsModel.findById(SETTINGS_ID).lean();
  if (!doc) return { ...DEFAULT_SITE_SETTINGS };
  return {
    solidNavbar: !!doc.solidNavbar,
    googleRating: doc.googleRating ?? DEFAULT_SITE_SETTINGS.googleRating,
    googleReviewCount: doc.googleReviewCount ?? DEFAULT_SITE_SETTINGS.googleReviewCount,
    updatedBy: doc.updatedBy,
    updatedAt: doc.updatedAt,
  };
}

// What the website needs — no "who saved it".
export async function getPublicSiteSettings(): Promise<SiteSettings> {
  const { solidNavbar, googleRating, googleReviewCount } = await getSiteSettings();
  return { solidNavbar, googleRating, googleReviewCount };
}

export async function updateSiteSettings(data: Partial<SiteSettings>, actor: ActorSnapshot) {
  await SettingsModel.findByIdAndUpdate(SETTINGS_ID, { $set: { ...data, updatedBy: actor } }, { upsert: true, runValidators: true });
  return getSiteSettings();
}
