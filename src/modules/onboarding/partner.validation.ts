import { z } from 'zod';
import { normalizePhone } from '../customer-profiles/customerProfile.sync';
import { CHECKED_PAPERS, isMasked, isMaskedLicence, PAPER_STATUSES } from './partnerIdentity';
import { CERTIFICATE_STATUSES } from './partnerProfile';

// What every partner form sends, whichever screen it comes from.

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
export const pincode = z.string().trim().regex(/^[1-9]\d{5}$/, 'Enter a 6-digit pincode');
/** Takes "+91 98…", "098…" and "98… …"; gives 10 digits. */
export const mobile = z.string().trim().transform(normalizePhone).refine((v) => !!v, 'Enter a 10-digit mobile number');
export const emptyToUndefined = (v: unknown) => (typeof v === 'string' && !v.trim() ? undefined : v);
export const optionalEmail = z.preprocess(emptyToUndefined, z.string().trim().toLowerCase().email('Enter a valid email').max(120).optional());

// A certificate is good until the end of its last day in India, not until
// 5:30 in the morning (midnight in London), which is what a bare date means.
const lastDay = z.preprocess((v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T23:59:59.000+05:30` : emptyToUndefined(v) ?? undefined), z.coerce.date().optional());

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:30');

const newCertificate = z.object({
  skillKey: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
  name: z.string().trim().min(2, 'Enter the certificate name').max(120),
  issuedAt: z.preprocess((v) => emptyToUndefined(v) ?? undefined, z.coerce.date().optional()),
  expiresAt: lastDay,
  fileId: z.preprocess((v) => emptyToUndefined(v) ?? undefined, objectId.optional()),
});

export const partnerProfileInput = z.object({
  businessCategories: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  skillKeys: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
  certificates: z.array(newCertificate.extend({
    _id: objectId.optional(),
    // Only the office's answer counts (partnerProfile.service).
    status: z.enum(CERTIFICATE_STATUSES).optional(),
    note: z.string().trim().max(300).optional(),
  })).max(40, 'Up to 40 certificates').optional(),
  preferredPincodes: z.array(pincode).max(300, 'Up to 300 pincodes').optional(),
  localities: z.array(z.object({ pincode, name: z.string().trim().min(1).max(120) })).max(500).optional(),
  workingDays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  // null = any time.
  workingHours: z.object({ start: hhmm, end: hhmm }).refine((h) => h.start < h.end, 'The end time must be after the start time').nullable().optional(),
  experienceYears: z.number().int().min(0).max(60).optional(),
});
export type PartnerProfileInput = z.infer<typeof partnerProfileInput>;

/** A form that shows the masked PAN sends it back as it was. */
export const pan = z.preprocess(emptyToUndefined, z.string().trim().toUpperCase().optional())
  .refine((v) => !v || /^[A-Z]{5}\d{4}[A-Z]$/.test(v) || isMasked(v), 'PAN looks wrong. It should look like ABCDE1234F');

export const aadhaarLast4 = z.preprocess(emptyToUndefined, z.string().trim().regex(/^\d{4}$/, 'Enter only the last 4 digits of the Aadhaar').optional());

/** Older licences have other lengths, so only the shape is checked. The masked number coming back means "not changed". */
const licenceNumber = z.preprocess((v) => (typeof v === 'string' ? emptyToUndefined(v.replace(/[\s-]/g, '').toUpperCase()) : v ?? undefined), z.string().max(30).optional())
  .refine((v) => !v || isMaskedLicence(v) || /^[A-Z]{2}[0-9]{2}[A-Z0-9]{9,12}$/.test(v), 'Check the number on the licence');
const isRealDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const licenceDay = z.preprocess((v) => emptyToUndefined(v) ?? undefined, z.string().trim().optional())
  .refine((v) => !v || (isRealDay(v) && Number(v.slice(0, 4)) < new Date().getFullYear() + 60), 'Check the date until which the licence is valid');

const fileId = z.preprocess((v) => emptyToUndefined(v) ?? undefined, objectId.optional());
/** null takes the picture away; '' and nothing leave it as it is. */
const backFileId = z.preprocess(emptyToUndefined, objectId.nullable().optional());

export const licenceNumberAndDay = z.object({ number: licenceNumber, expiresAt: licenceDay });

export const identityInput = z.object({
  panNumber: pan,
  aadhaarLast4,
  panFileId: fileId,
  aadhaarFileId: fileId,
  aadhaarBackFileId: backFileId,
  /** Optional: not everybody drives. */
  drivingLicence: licenceNumberAndDay.extend({ fileId, backFileId }).nullable().optional(),
});
/** A company also has its owner's photo, the GST certificate and a bank proof. Its PAN is a field of the vendor. */
export const vendorIdentityInput = identityInput.omit({ panNumber: true }).extend({ photoFileId: fileId, gstFileId: fileId, bankFileId: fileId });

export const paperReview = z.object({
  item: z.enum(CHECKED_PAPERS),
  status: z.enum(PAPER_STATUSES),
  note: z.string().trim().max(300).optional(),
}).refine((v) => v.status !== 'REJECTED' || (v.note?.length ?? 0) >= 3, { path: ['note'], message: 'Say why, so the partner can fix it' });
export type PaperReview = z.infer<typeof paperReview>;

export const addressFields = {
  exactAddress: z.preprocess(emptyToUndefined, z.string().trim().min(5, 'Enter the full address').max(300).optional()),
  pincode: z.preprocess(emptyToUndefined, pincode.optional()),
  city: z.preprocess(emptyToUndefined, z.string().trim().min(2, 'Enter the city').max(80).optional()),
  district: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
  state: z.preprocess(emptyToUndefined, z.string().trim().min(2, 'Enter the state').max(80).optional()),
};

/** A signed-in partner adds own papers. Photo, GST and bank proof in `identity` are the owner's. */
export const ownPapersInput = z.object({
  identity: identityInput.extend({ photoFileId: fileId, gstFileId: fileId, bankFileId: fileId }).optional(),
  profilePhotoFileId: fileId,
  certificates: z.array(newCertificate.extend({ fileId: objectId })).max(10, 'Up to 10 certificates at a time').optional(),
}).refine((v) => v.identity || v.profilePhotoFileId || v.certificates?.length, 'Add at least one document');
export type OwnPapersInput = z.infer<typeof ownPapersInput>;
