import { z } from 'zod';
import { DATA_SCOPES } from './users.types';
import { mobile } from '../onboarding/partner.validation';

// Not z.enum(ROLES) — a role can also be a custom role slug (customRoles.model.ts).
// Real validity (built-in ROLES OR an existing CustomRole) is checked in
// users.service.ts's assertValidRole(), which returns a proper 422 with a
// field-level error, same as any other business-rule validation failure.
const roleSchema = z.string().min(1);

const communicationConsentSchema = z.object({
  whatsappMarketing: z.enum(['GRANTED', 'REVOKED', 'NOT_ASKED']).optional(),
  emailMarketing: z.enum(['GRANTED', 'REVOKED', 'NOT_ASKED']).optional(),
});

export const createUserSchema = z.object({
  name: z.string().min(2),
  email: z.string().email().optional(),
  mobile,
  password: z.string().min(8, 'Password must be at least 8 characters'),
  role: roleSchema,
  branchId: z.string().optional(),
  subBranchId: z.string().optional(),
  teamId: z.string().optional(),
  vendorId: z.string().optional(),
  communicationConsent: communicationConsentSchema.optional(),
});

export const updateUserSchema = z.object({
  name: z.string().min(2).optional(),
  email: z.string().email().optional(),
  role: roleSchema.optional(),
  branchId: z.string().optional(),
  subBranchId: z.string().optional(),
  teamId: z.string().optional(),
  vendorId: z.string().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  communicationConsent: communicationConsentSchema.optional(),
});

export const listUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  role: roleSchema.optional(),
  branchId: z.string().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  /** Everyone who works with us; customers live in the same collection. */
  staff: z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean().optional()),
  q: z.string().trim().max(80).optional(),
});

export const rolePermissionRoleParamSchema = z.object({
  role: roleSchema,
});

// validate() replaces req.params entirely with the parsed result — a schema
// missing `id` would silently strip it for the /:role/permissions/:id routes.
export const rolePermissionIdParamSchema = z.object({
  role: roleSchema,
  id: z.string().min(1),
});

export const createRolePermissionSchema = z.object({
  module: z.string().min(1),
  action: z.string().min(1),
  dataScope: z.enum(DATA_SCOPES),
});

export const updateRolePermissionSchema = z.object({
  dataScope: z.enum(DATA_SCOPES),
});

export const createCustomRoleSchema = z.object({
  name: z.string().min(2),
  description: z.string().optional(),
});

export const updateCustomRoleStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'INACTIVE']),
});

// Admin Section → Menu Access. null removes the restriction (all menus).
export const updateMenuAccessSchema = z.object({
  menuAccess: z.array(z.string().trim().min(1).max(160)).max(300).nullable(),
}).strict();
