import { z } from 'zod';
import { addressFields, emptyToUndefined, identityInput, mobile, objectId, optionalEmail, partnerProfileInput } from '../onboarding/partner.validation';

const optionalId = z.preprocess((v) => emptyToUndefined(v) ?? undefined, objectId.optional());
// '' or null takes the person out of the sub-branch or team.
const clearableId = z.preprocess((v) => (v === '' ? null : v), objectId.nullable().optional());

const personFields = {
  name: z.string().trim().min(2, 'Enter the full name').max(80),
  mobile,
  email: optionalEmail,
  role: z.enum(['TECHNICIAN', 'EMPLOYEE']).optional(),
  profilePhotoFileId: optionalId,
  ...addressFields,
  identity: identityInput.optional(),
  partnerProfile: partnerProfileInput.optional(),
};

const jobFields = {
  skills: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  certifications: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  dailyCapacity: z.number().int().min(1, 'At least 1 job a day').max(50).optional(),
  active: z.boolean().optional(),
};

// Two forms: link a login that exists (`userId`), or give the person's
// details and get the login and the employee together.
export const createEmployeeSchema = z.object({
  userId: optionalId,
  branchId: objectId,
  subBranchId: optionalId,
  teamId: optionalId,
  ...jobFields,
  ...personFields,
  name: personFields.name.optional(),
  mobile: mobile.optional(),
}).superRefine((value, ctx) => {
  if (value.userId) return;
  if (!value.name) ctx.addIssue({ code: 'custom', path: ['name'], message: 'Enter the full name' });
  if (!value.mobile) ctx.addIssue({ code: 'custom', path: ['mobile'], message: 'Enter a 10-digit mobile number' });
});
export type CreateEmployeeInput = z.infer<typeof createEmployeeSchema>;

export const updateEmployeeSchema = z.object({
  userId: optionalId,
  branchId: optionalId,
  subBranchId: clearableId,
  teamId: clearableId,
  ...jobFields,
  ...personFields,
  name: personFields.name.optional(),
  mobile: mobile.optional(),
});
export type UpdateEmployeeInput = z.infer<typeof updateEmployeeSchema>;

export const fcmTokenSchema = z.object({
  token: z.string().min(1),
});

// Deliberately narrow (only `availability`) rather than reusing
// updateEmployeeSchema — a technician self-service toggle must not be able
// to also change their own branchId/skills/dailyCapacity/active just because
// they hold 'edit'+OWN on the employees module (that grant exists only so
// PATCH /employees/me/fcm-token and this endpoint work).
export const updateAvailabilitySchema = z.object({
  availability: z.array(
    z.object({
      day: z.number().int().min(0).max(6),
      available: z.boolean(),
    })
  ),
});

export const listEmployeesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  branchId: z.string().optional(),
  skill: z.string().optional(),
  active: z.preprocess((v) => (v === 'false' ? false : v === 'true' ? true : v), z.boolean().optional()),
  q: z.string().trim().max(80).optional(),
});
