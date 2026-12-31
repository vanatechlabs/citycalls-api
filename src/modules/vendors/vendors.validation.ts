import { z } from 'zod';
import { officeBankDetails } from '../onboarding/bankChange.validation';
import { mobile, objectId, optionalEmail, emptyToUndefined, identityInput, pan, partnerProfileInput, vendorIdentityInput } from '../onboarding/partner.validation';
import { storedMobile } from '../users/mobile';

const vendorContactSchema = z.object({
  name: z.string().trim(),
  // Contacts can be landlines, so an odd number stays as typed.
  mobile: z.string().transform(storedMobile),
  role: z.string().optional(),
  email: z.preprocess(emptyToUndefined, z.string().trim().email().optional()),
  whatsappMarketingConsent: z.enum(['GRANTED', 'REVOKED', 'NOT_ASKED']).default('NOT_ASKED'),
  emailMarketingConsent: z.enum(['GRANTED', 'REVOKED', 'NOT_ASKED']).default('NOT_ASKED'),
});

/** The owner's login for the Vendor app, made together with the company or added later. */
const ownerLogin = z.object({ name: z.string().trim().min(2, 'Enter the owner\'s name').max(80), mobile, email: optionalEmail });

const extras = {
  gst: z.string().trim().toUpperCase().optional(),
  pan,
  bankDetails: officeBankDetails.optional(),
  agreement: z.object({ url: z.string(), expiryDate: z.coerce.date() }).optional(),
  commissionRate: z.number().min(0).max(100).optional(),
  serviceCommissionRates: z.array(z.object({ serviceId: objectId, rate: z.number().min(0).max(100) })).optional(),
  active: z.boolean().optional(),
  partnerProfile: partnerProfileInput.optional(),
  identity: vendorIdentityInput.optional(),
  ownerLogin: ownerLogin.optional(),
};

export const createVendorSchema = z.object({
  companyName: z.string().trim().min(2),
  contactPersons: z.array(vendorContactSchema).default([]),
  serviceAreas: z.object({ pinCodes: z.array(z.string()).default([]) }).default({ pinCodes: [] }),
  servicesOffered: z.array(z.string()).default([]),
  brandsHandled: z.array(z.string()).default([]),
  productTypesHandled: z.array(z.string()).default([]),
  skills: z.array(z.string()).default([]),
  commissionModel: z.enum(['FIXED', 'SERVICE_WISE']).default('FIXED'),
  ...extras,
});
export type CreateVendorInput = z.infer<typeof createVendorSchema>;

// Explicit (not createVendorSchema.partial()) — see updateCustomerSchema
// in customers.validation.ts for why: .partial() over .default()-bearing
// fields still applies the default on an omitted key, which would reset
// serviceAreas/servicesOffered/skills/etc. to empty on any partial PATCH.
export const updateVendorSchema = z.object({
  companyName: z.string().trim().min(2).optional(),
  contactPersons: z.array(vendorContactSchema).optional(),
  serviceAreas: z.object({ pinCodes: z.array(z.string()).default([]) }).optional(),
  servicesOffered: z.array(z.string()).optional(),
  brandsHandled: z.array(z.string()).optional(),
  productTypesHandled: z.array(z.string()).optional(),
  skills: z.array(z.string()).optional(),
  commissionModel: z.enum(['FIXED', 'SERVICE_WISE']).optional(),
  ...extras,
});
export type UpdateVendorInput = z.infer<typeof updateVendorSchema>;

export const blacklistVendorSchema = z.object({
  blacklisted: z.boolean(),
  blacklistReason: z.string().optional(),
});

// z.coerce.boolean() reads "false" as true.
const flag = z.preprocess((v) => (v === 'false' ? false : v === 'true' ? true : v), z.boolean().optional());

export const listVendorsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  pinCode: z.string().optional(),
  businessCategory: z.string().trim().max(60).optional(),
  active: flag,
  blacklisted: flag,
  q: z.string().trim().max(80).optional(),
});

const skills = z.array(z.string().trim().min(1).max(80)).max(50);
const optionalId = z.preprocess((v) => emptyToUndefined(v) ?? undefined, objectId.optional());

// Vendor owner/manager onboarding their own technician from the field app:
// creates the login (OTP on this mobile) and the team membership together.
export const inviteVendorTechnicianSchema = z.object({
  name: z.string().trim().min(2).max(80),
  mobile,
  email: optionalEmail,
  skills: skills.default([]),
  partnerProfile: partnerProfileInput.optional(),
  identity: identityInput.optional(),
  profilePhotoFileId: optionalId,
});
export type InviteTechnicianInput = z.infer<typeof inviteVendorTechnicianSchema>;

export const updateVendorTechnicianSchema = z.object({
  active: z.boolean().optional(),
  skills: skills.optional(),
  partnerProfile: partnerProfileInput.optional(),
  identity: identityInput.optional(),
  profilePhotoFileId: optionalId,
}).refine((value) => Object.values(value).some((v) => v !== undefined), 'Nothing to update');
export type UpdateTechnicianInput = z.infer<typeof updateVendorTechnicianSchema>;

/** Links a technician login that exists. The invite is the usual way. */
export const createVendorTechnicianSchema = z.object({
  userId: objectId,
  // The address of the request says which vendor; older screens also send it here.
  vendorId: z.string().optional(),
  skills: skills.default([]),
});
