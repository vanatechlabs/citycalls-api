import { z } from 'zod';

const vendorContactSchema = z.object({
  name: z.string(),
  mobile: z.string(),
  role: z.string().optional(),
  email: z.string().email().optional(),
  whatsappMarketingConsent: z.enum(['GRANTED', 'REVOKED', 'NOT_ASKED']).default('NOT_ASKED'),
  emailMarketingConsent: z.enum(['GRANTED', 'REVOKED', 'NOT_ASKED']).default('NOT_ASKED'),
});

export const createVendorSchema = z.object({
  companyName: z.string().min(2),
  contactPersons: z
    .array(vendorContactSchema)
    .default([]),
  serviceAreas: z.object({ pinCodes: z.array(z.string()).default([]) }).default({ pinCodes: [] }),
  servicesOffered: z.array(z.string()).default([]),
  brandsHandled: z.array(z.string()).default([]),
  productTypesHandled: z.array(z.string()).default([]),
  skills: z.array(z.string()).default([]),
  gst: z.string().optional(),
  pan: z.string().optional(),
  // Previously missing entirely from validation despite being real fields on
  // IVendor/vendorSchema (vendors.model.ts) — silently stripped by validate().
  bankDetails: z
    .object({ accountNumber: z.string(), ifsc: z.string(), accountHolderName: z.string() })
    .optional(),
  agreement: z.object({ url: z.string(), expiryDate: z.coerce.date() }).optional(),
  commissionModel: z.enum(['FIXED', 'SERVICE_WISE']).default('FIXED'),
  commissionRate: z.number().min(0).max(100).optional(),
  serviceCommissionRates: z.array(z.object({ serviceId: z.string().regex(/^[a-f0-9]{24}$/i), rate: z.number().min(0).max(100) })).optional(),
  active: z.boolean().optional(),
});

// Explicit (not createVendorSchema.partial()) — see updateCustomerSchema
// in customers.validation.ts for why: .partial() over .default()-bearing
// fields still applies the default on an omitted key, which would reset
// serviceAreas/servicesOffered/skills/etc. to empty on any partial PATCH.
export const updateVendorSchema = z.object({
  companyName: z.string().min(2).optional(),
  contactPersons: z.array(vendorContactSchema).optional(),
  serviceAreas: z.object({ pinCodes: z.array(z.string()).default([]) }).optional(),
  servicesOffered: z.array(z.string()).optional(),
  brandsHandled: z.array(z.string()).optional(),
  productTypesHandled: z.array(z.string()).optional(),
  skills: z.array(z.string()).optional(),
  gst: z.string().optional(),
  pan: z.string().optional(),
  bankDetails: z
    .object({ accountNumber: z.string(), ifsc: z.string(), accountHolderName: z.string() })
    .optional(),
  agreement: z.object({ url: z.string(), expiryDate: z.coerce.date() }).optional(),
  commissionModel: z.enum(['FIXED', 'SERVICE_WISE']).optional(),
  commissionRate: z.number().min(0).max(100).optional(),
  serviceCommissionRates: z.array(z.object({ serviceId: z.string().regex(/^[a-f0-9]{24}$/i), rate: z.number().min(0).max(100) })).optional(),
  active: z.boolean().optional(),
});

export const blacklistVendorSchema = z.object({
  blacklisted: z.boolean(),
  blacklistReason: z.string().optional(),
});

export const listVendorsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  pinCode: z.string().optional(),
  active: z.coerce.boolean().optional(),
  blacklisted: z.coerce.boolean().optional(),
  q: z.string().optional(),
});

// Vendor owner/manager onboarding their own technician from the field app:
// creates the login (OTP on this mobile) and the team membership together.
export const inviteVendorTechnicianSchema = z.object({
  name: z.string().trim().min(2).max(80),
  mobile: z.string().trim().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit mobile number'),
  skills: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
});

export const updateVendorTechnicianSchema = z.object({
  active: z.boolean().optional(),
  skills: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
}).refine((value) => value.active !== undefined || value.skills !== undefined, 'Nothing to update');

export const createVendorTechnicianSchema = z.object({
  userId: z.string(),
  vendorId: z.string(),
  skills: z.array(z.string()).default([]),
});
