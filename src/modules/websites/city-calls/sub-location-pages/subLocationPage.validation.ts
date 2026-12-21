import { Types } from 'mongoose';
import { z } from 'zod';
import { slugSchema } from '../blogs/blogs.validation';
import { pageContentCreateFields, pageContentFields } from '../location-pages/locationPage.validation';

const objectId = z.string().refine((value) => Types.ObjectId.isValid(value), 'Please select the location page');

const fields = {
  // The location page this area belongs to.
  parentId: objectId,
  location: z.string().trim().min(2, 'Sub location / area is required').max(80),
  slug: slugSchema,
  ...pageContentFields,
};

export const createSubLocationPageSchema = z
  .object({ parentId: fields.parentId, location: fields.location, slug: fields.slug, ...pageContentCreateFields })
  .strict();

// Partial update — e.g. only the status from the list, or images after upload.
export const updateSubLocationPageSchema = z
  .object(Object.fromEntries(Object.entries(fields).map(([key, schema]) => [key, schema.optional()])) as {
    [K in keyof typeof fields]: z.ZodOptional<(typeof fields)[K]>;
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'At least one field must be supplied' });

export type CreateSubLocationPageInput = z.infer<typeof createSubLocationPageSchema>;
export type UpdateSubLocationPageInput = z.infer<typeof updateSubLocationPageSchema>;
