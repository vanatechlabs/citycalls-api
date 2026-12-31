import { Schema, model } from 'mongoose';
import { z } from 'zod';
import { ActorSnapshot, actorSnapshotSchema } from '../../../../lib/actor';
import { outsideTags } from './siteScripts';

// Admin Section → Settings → Website look. Site-wide switches for the public
// CityCalls website.

const webAddress = z.string().trim().max(1000).refine((v) => v === '' || /^https:\/\/[^\s<>"']+$/.test(v), 'Must be an https:// address');

// One office on the contact page.
const officeSchema = z.object({
  title: z.string().trim().min(1, 'Every office needs a name').max(60),
  address: z.string().trim().min(1, 'Every office needs an address').max(250),
  // Only Google's own map goes into the page's frame.
  mapEmbed: z.string().trim().max(2000).refine((v) => v === '' || /^https:\/\/www\.google\.com\/maps\/embed\?[^\s<>"']+$/.test(v), 'Use the map from Google Maps → Share → Embed a map'),
  directions: webAddress,
}).strict();

const scripts = z.string().trim().max(20_000).superRefine((value, ctx) => {
  const stray = outsideTags(value);
  if (stray) ctx.addIssue({ code: 'custom', message: `Paste only complete <script>, <noscript>, <meta> or <link> tags. This does not belong here: ${stray.slice(0, 60)}` });
});

export const siteSettingsSchema = z.object({
  // ON: the solid black navbar on every page. OFF: the navbar is see-through
  // over pages that open with a photo banner (and turns to glass on scroll).
  solidNavbar: z.boolean(),
  // The rating and number of reviews on CityCalls' Google profile, shown on
  // the location pages. 0 reviews: not shown.
  googleRating: z.number().min(1).max(5).multipleOf(0.1),
  googleReviewCount: z.number().int().min(0).max(1_000_000),
  // Empty: the logo that ships with the website.
  logoUrl: webAddress,
  offices: z.array(officeSchema).max(6),
  // Admin → Advanced SEO. Empty Analytics ID: no Google Analytics.
  gaMeasurementId: z.string().trim().regex(/^(G-[A-Z0-9]{4,20})?$/, 'Looks like G-XXXXXXXXXX'),
  headerScripts: scripts,
  footerScripts: scripts,
}).strict();

/** They run on every visitor's page, so only a Super Admin changes them. */
export const SCRIPT_SETTINGS = ['gaMeasurementId', 'headerScripts', 'footerScripts'] as const;

// Each card in admin saves its own settings; the others stay as they are.
export const siteSettingsUpdateSchema = siteSettingsSchema.partial().refine((data) => Object.keys(data).length > 0, 'Nothing to save');

export type SiteSettings = z.infer<typeof siteSettingsSchema>;

// What the website showed before these could be changed here.
export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  solidNavbar: false, googleRating: 4.9, googleReviewCount: 229,
  logoUrl: '', gaMeasurementId: 'G-V5033YQ6FX', headerScripts: '', footerScripts: '',
  offices: [
    {
      title: 'Noida Office', address: 'First Floor, A 24, A Block, Sector 63, Noida, Uttar Pradesh 201301',
      mapEmbed: 'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3502.0020558310325!2d77.37870667495676!3d28.629700484210126!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x390cef4b0772e925%3A0x87a8c45aaafbeac6!2sCityCalls!5e0!3m2!1sen!2sin!4v1795411256827!5m2!1sen!2sin',
      directions: 'https://www.google.com/maps/search/?api=1&query=CityCalls+A+24+A+Block+Sector+63+Noida+201301',
    },
    {
      title: 'Ghaziabad Office', address: 'Sector 10, Raj Nagar, Ghaziabad, Uttar Pradesh 201002',
      mapEmbed: 'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d112024.79835134117!2d77.23935890804523!3d28.666456488559664!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x390cf1e7c6d74735%3A0xf40e0c1b03cc114f!2sCityCalls!5e0!3m2!1sen!2sin!4v1784698469970!5m2!1sen!2sin',
      directions: 'https://www.google.com/maps/search/?api=1&query=CityCalls+Sector+10+Raj+Nagar+Ghaziabad+201002',
    },
  ],
};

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
    logoUrl: String,
    offices: { type: [{ _id: false, title: String, address: String, mapEmbed: String, directions: String }], default: undefined },
    gaMeasurementId: String,
    headerScripts: String,
    footerScripts: String,
    updatedBy: { type: actorSnapshotSchema },
  },
  { timestamps: true }
);
const SettingsModel = model<SettingsDoc>('CityCallsSiteSettings', settingsSchema, 'cityCallsSiteSettings');

const SETTINGS_ID = 'default';

export async function getSiteSettings(): Promise<SiteSettings & { updatedBy?: ActorSnapshot; updatedAt?: Date }> {
  const doc = await SettingsModel.findById(SETTINGS_ID).lean();
  if (!doc) return { ...DEFAULT_SITE_SETTINGS };
  const saved = Object.fromEntries(Object.keys(DEFAULT_SITE_SETTINGS).map((key) => [key, doc[key as keyof SiteSettings] ?? DEFAULT_SITE_SETTINGS[key as keyof SiteSettings]])) as unknown as SiteSettings;
  return {
    ...saved,
    updatedBy: doc.updatedBy,
    updatedAt: doc.updatedAt,
  };
}

// What the website needs — no "who saved it".
export async function getPublicSiteSettings(): Promise<SiteSettings> {
  const { updatedBy: _by, updatedAt: _at, ...settings } = await getSiteSettings();
  return settings;
}

export async function updateSiteSettings(data: Partial<SiteSettings>, actor: ActorSnapshot) {
  await SettingsModel.findByIdAndUpdate(SETTINGS_ID, { $set: { ...data, updatedBy: actor } }, { upsert: true, runValidators: true });
  return getSiteSettings();
}
