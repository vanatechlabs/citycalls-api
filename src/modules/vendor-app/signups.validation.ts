import { z } from 'zod';
import { aadhaarLast4, addressFields, emptyToUndefined, licenceNumberAndDay, mobile, objectId, optionalEmail, partnerProfileInput, pincode } from '../onboarding/partner.validation';
import { PARTNER_TYPES, SIGNUP_DOCUMENT_KINDS, VENDOR_SIGNUP_STATUSES } from './vendorApp.model';

// "Apply to join" from the vendor app. A request of the released app (no
// partnerType) must stay valid exactly as it was.

const optionalText = (schema: z.ZodString) => z.preprocess(emptyToUndefined, schema.optional());

const signupDocument = z.object({
  kind: z.enum(SIGNUP_DOCUMENT_KINDS),
  /** Aadhaar and driving licence. Without it the first one is the front, a second one the back. */
  side: z.enum(['FRONT', 'BACK']).optional(),
  name: optionalText(z.string().trim().max(120)),
  /** The ticket POST /public/vendor-signups/documents answered with. */
  uploadId: z.string().trim().regex(/^[a-f\d]{24}\.[a-f\d]{32}$/i, 'Upload this document again'),
});
const documents = z.array(signupDocument).max(20, 'Up to 20 documents');

type Paper = { kind: string };
const hasLicencePicture = (documents?: Paper[]) => !!documents?.some((d) => d.kind === 'DRIVING_LICENCE');

export const vendorSignupSchema = z.object({
  partnerType: z.enum(PARTNER_TYPES).optional(),
  companyName: optionalText(z.string().trim().min(2, 'Enter the business name').max(120)),
  contactName: z.string().trim().min(2, 'Enter your name').max(80),
  mobile,
  email: optionalEmail,
  city: z.string().trim().min(2, 'Enter your city').max(60),
  pinCodes: z.array(pincode).max(50).default([]),
  skills: z.array(z.string().trim().min(2).max(80)).max(50).default([]),
  teamSize: z.coerce.number().int().min(1).max(500).optional(),
  gst: optionalText(z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'GST number looks wrong')),
  pan: optionalText(z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'PAN looks wrong')),
  aadhaarLast4,
  /** Optional. With it, a document of the kind DRIVING_LICENCE is needed, and the other way round. */
  drivingLicence: licenceNumberAndDay.nullable().optional(),
  note: z.string().trim().max(500).optional(),
  website: z.string().max(200).optional(),
  exactAddress: addressFields.exactAddress,
  pincode: addressFields.pincode,
  district: addressFields.district,
  state: addressFields.state,
  experienceYears: z.coerce.number().int().min(0).max(60).optional(),
  partnerProfile: partnerProfileInput.optional(),
  documents: documents.optional(),
}).superRefine((value, ctx) => {
  const missing = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  if (value.partnerType !== 'EMPLOYEE' && !value.companyName) missing('companyName', 'Enter the business name');
  // Asked for since both kinds exist; the released app never made it a must.
  if (value.partnerType === 'VENDOR' && !value.email) missing('email', 'Enter your email address');
  if (!value.pinCodes.length && !value.partnerProfile?.preferredPincodes?.length) missing('pinCodes', 'Add at least one PIN code you serve');
  if (!value.skills.length && !value.partnerProfile?.skillKeys?.length) missing('skills', 'Add at least one service you do');
  if ((value.drivingLicence?.number || value.drivingLicence?.expiresAt) && !hasLicencePicture(value.documents)) {
    ctx.addIssue({ code: 'custom', path: ['drivingLicence', 'fileId'], message: 'Add a photo or PDF of the driving licence' });
  }
});
export type VendorSignupInput = z.infer<typeof vendorSignupSchema>;

export const signupStatusQuerySchema = z.object({ mobile });

/** The applicant's answer to "please send more documents". */
export const signupDocumentsSchema = z.object({
  mobile,
  documents: documents.min(1, 'Add at least one document'),
  /** Number and last day, when the licence is among the documents and we don't have them yet. */
  drivingLicence: licenceNumberAndDay.nullable().optional(),
});
export type SignupDocumentsInput = Omit<z.infer<typeof signupDocumentsSchema>, 'mobile'>;

/** The office adds a paper the applicant handed over. Uploaded before as a PARTNER_DRAFT file. */
export const addPapersSchema = z.object({
  documents: z.array(signupDocument.omit({ uploadId: true }).extend({ fileId: objectId })).min(1, 'Add at least one document').max(20, 'Up to 20 documents'),
  drivingLicence: licenceNumberAndDay.nullable().optional(),
});
export type AddPapersInput = z.infer<typeof addPapersSchema>;
export type SignupDocumentInput = z.infer<typeof signupDocument>;

export const listSignupsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(VENDOR_SIGNUP_STATUSES).optional(),
  partnerType: z.enum(PARTNER_TYPES).optional(),
  q: z.string().trim().max(80).optional(),
});
export type ListSignupsParams = z.infer<typeof listSignupsQuerySchema>;

const optionalId = z.preprocess((v) => emptyToUndefined(v) ?? undefined, objectId.optional());
export const approveSignupSchema = z.object({
  /** Vendor companies only. */
  commissionRate: z.coerce.number().min(0).max(100).optional(),
  note: z.string().trim().max(300).optional(),
  /** Employees only: where they will work. */
  branchId: optionalId,
  subBranchId: optionalId,
  teamId: optionalId,
  role: z.enum(['TECHNICIAN', 'EMPLOYEE']).optional(),
  dailyCapacity: z.coerce.number().int().min(1).max(50).optional(),
});
export type ApproveSignupInput = z.infer<typeof approveSignupSchema>;

export const rejectSignupSchema = z.object({
  note: z.string().trim().min(3, 'Say why, so the team can tell the applicant').max(300),
});

export const requestDocumentsSchema = z.object({
  note: z.preprocess((v) => v ?? '', z.string().trim().max(300)),
  documents: z.array(z.string().trim().min(2).max(80)).min(1, 'Say which documents you need').max(10),
});
