import { z } from 'zod';

const priceOptionSchema = z.object({
  key: z.string().trim().min(1).max(40).regex(/^[a-z0-9_-]+$/i, 'Use letters, numbers, - or _'),
  label: z.string().trim().min(1).max(60),
  price: z.number().positive(),
  mrp: z.number().nonnegative().optional(),
});

// Visiting charges are no longer billed: the field stays for old records but
// is always stored as 0.
const pricingSchema = z
  .object({
    mode: z.enum(['FIXED', 'HOURLY', 'ESTIMATE']).optional(),
    hourlyRate: z.number().nonnegative().optional(),
    basePrice: z.number().nonnegative().default(0),
    visitingCharge: z.number().nonnegative().default(0).transform(() => 0),
    inspectionCharge: z.number().nonnegative().default(0),
    emergencyCharge: z.number().nonnegative().default(0),
    mrp: z.number().nonnegative().optional(),
    options: z.array(priceOptionSchema).max(12).optional(),
  })
  .refine((p) => !p.options || new Set(p.options.map((o) => o.key.toLowerCase())).size === p.options.length, {
    message: 'Each price option needs a different key',
    path: ['options'],
  });

// '' or null clears the sub-category (the app then groups the service by name).
const subCategoryIdSchema = z.preprocess(
  (value) => (value === '' ? null : value),
  z.string().regex(/^[a-f\d]{24}$/i, 'Pick a valid sub-category').nullable().optional(),
);

export const createServiceSchema = z.object({
  name: z.string().min(2),
  description: z.string().optional(),
  categoryId: z.string(),
  subCategoryId: subCategoryIdSchema,
  applicableBrandIds: z.array(z.string()).default([]),
  applicableProductTypeIds: z.array(z.string()).default([]),
  complaintTypeIds: z.array(z.string()).default([]),
  symptomIds: z.array(z.string()).default([]),
  defectIds: z.array(z.string()).default([]),
  solutionTypeIds: z.array(z.string()).default([]),
  requiredSkills: z.array(z.string()).default([]),
  expectedDurationMinutes: z.number().default(60),
  pricing: pricingSchema.default({ basePrice: 0, visitingCharge: 0, inspectionCharge: 0, emergencyCharge: 0 }),
  taxRateId: z.string().optional(),
  warrantyPeriodDays: z.number().default(0),
  reopenPeriodDaysOverride: z.number().optional(),
  requiredDocuments: z.array(z.string()).default([]),
  requiredImages: z.object({ before: z.number().default(0), after: z.number().default(0) }).default({ before: 0, after: 0 }),
  mandatoryChecklist: z.array(z.string()).default([]),
  slaMinutes: z.number().default(1440),
  active: z.boolean().optional(),
});

export const updateServiceSchema = z.object({
  name: z.string().min(2).optional(),
  description: z.string().optional(),
  categoryId: z.string().optional(),
  subCategoryId: subCategoryIdSchema,
  applicableBrandIds: z.array(z.string()).optional(),
  applicableProductTypeIds: z.array(z.string()).optional(),
  complaintTypeIds: z.array(z.string()).optional(),
  symptomIds: z.array(z.string()).optional(),
  defectIds: z.array(z.string()).optional(),
  solutionTypeIds: z.array(z.string()).optional(),
  requiredSkills: z.array(z.string()).optional(),
  expectedDurationMinutes: z.number().optional(),
  pricing: pricingSchema.optional(),
  taxRateId: z.string().optional(),
  warrantyPeriodDays: z.number().optional(),
  reopenPeriodDaysOverride: z.number().optional(),
  requiredDocuments: z.array(z.string()).optional(),
  requiredImages: z.object({ before: z.number().default(0), after: z.number().default(0) }).optional(),
  mandatoryChecklist: z.array(z.string()).optional(),
  slaMinutes: z.number().optional(),
  active: z.boolean().optional(),
});

export const listServicesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  active: z
    .preprocess((val) => {
      if (val === 'true' || val === true) return true;
      if (val === 'false' || val === false) return false;
      return undefined;
    }, z.boolean().optional()),
  categoryId: z.string().optional(),
  productTypeId: z.string().optional(),
  pinCode: z.string().optional(),
  q: z.string().optional(),
  vertical: z.string().optional(),
});

export const bulkChangeCategorySchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
  categoryId: z.string().min(1),
});
