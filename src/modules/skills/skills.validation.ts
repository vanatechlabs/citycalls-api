import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const categoryKeys = z.array(z.string().trim().min(1).max(60)).min(1, 'Pick at least one category').max(20);

export const listSkillsQuerySchema = z.object({
  businessCategory: z.string().trim().max(60).optional(),
  q: z.string().trim().max(80).optional(),
  active: flag.optional(),
  archived: flag.optional(),
});

export const createSkillSchema = z.object({
  label: z.string().trim().min(2, 'Enter the skill name').max(80),
  businessCategories: categoryKeys,
  certificateRequired: z.boolean().optional(),
  active: z.boolean().optional(),
});

export const updateSkillSchema = z.object({
  label: z.string().trim().min(2, 'Enter the skill name').max(80).optional(),
  businessCategories: categoryKeys.optional(),
  certificateRequired: z.boolean().optional(),
  active: z.boolean().optional(),
}).refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');
