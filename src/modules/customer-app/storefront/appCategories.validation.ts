import { z } from 'zod';
import { ValidationError } from '../../../lib/errors';
import { MasterModel } from '../../config/master.model';
import { businessCategoryKeys } from '../../skills/businessCategory';
import { actionSchema, imageRef } from './storefront.validation';

// How a service category looks in the customer app. The settings live on the
// SERVICE_CATEGORY master itself (meta.app…), which both Masters and
// Customer App → App Storefront edit.

export const CATEGORY_LAYOUTS = ['card', 'wide'] as const;

const icon = z.string().trim().max(40);

export const saveAppCategoriesSchema = z.object({
  // In the order customers see them.
  categories: z.array(z.object({
    id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id'),
    visible: z.boolean().optional(),
    icon: icon.nullable().optional(),
    layout: z.enum(CATEGORY_LAYOUTS).optional(),
    // null = tapping it opens the category.
    action: actionSchema.nullable().optional(),
  }).strict()).min(1).max(100),
}).strict().refine((body) => new Set(body.categories.map((row) => row.id)).size === body.categories.length, { message: 'A category is listed twice', path: ['categories'] });
export type SaveAppCategories = z.infer<typeof saveAppCategoriesSchema>;

const categoryMetaSchema = z.looseObject({
  image: imageRef.nullable().optional(),
  icon: icon.nullable().optional(),
  appVisible: z.boolean().nullable().optional(),
  appLayout: z.enum(CATEGORY_LAYOUTS).nullable().optional(),
  appAction: actionSchema.nullable().optional(),
  businessCategory: z.string().trim().max(60).nullable().optional(),
});

/** Checks the settings we know on a service category; anything else in meta is left alone. */
export async function checkServiceCategoryMeta(meta: unknown): Promise<void> {
  if (meta === undefined || meta === null) return;
  const parsed = categoryMetaSchema.safeParse(meta);
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((issue) => ({ field: `meta.${issue.path.join('.')}`, code: 'INVALID', message: issue.message })));
  const key = parsed.data.businessCategory;
  if (!key || (await businessCategoryKeys()).includes(key)) return;
  // One that was switched off since stays valid for the categories already using it.
  if (await MasterModel.exists({ masterType: 'BUSINESS_CATEGORY', key })) return;
  throw new ValidationError([{ field: 'meta.businessCategory', code: 'INVALID', message: 'Pick a business category from the list' }]);
}
