import { z } from 'zod';

// Admin → SEO Manager → Advanced SEO → SEO Files: small text files served
// from the root of citycalls.in — llms.txt, search-engine verification files
// (google….html), extra .xml files.

export const SEO_FILE_TYPES = {
  txt: 'text/plain; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  html: 'text/html; charset=utf-8',
} as const;
export type SeoFileExtension = keyof typeof SEO_FILE_TYPES;

// The website makes these itself (robots.ts, sitemap.ts), so an upload can't replace them.
export const RESERVED_SEO_FILES = ['robots.txt', 'sitemap.xml'];

export const MAX_SEO_FILE_CHARS = 1_000_000;

// "llms.txt", "google1234abcd.html" — lowercase, one level, no paths.
export const seoFileNameSchema = z.string().trim().toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{0,99}\.(txt|xml|html)$/, 'Use a file name like llms.txt or google123abc.html (.txt, .xml or .html)')
  .refine((name) => !RESERVED_SEO_FILES.includes(name), 'robots.txt and sitemap.xml are made by the website automatically');

export const saveSeoFileSchema = z.object({
  name: seoFileNameSchema,
  content: z.string().min(1, 'The file is empty').max(MAX_SEO_FILE_CHARS, 'The file is too large (1 MB at most)'),
}).strict();

export const seoFileNameParamSchema = z.object({ name: seoFileNameSchema }).strict();

export const extensionOf = (name: string) => name.slice(name.lastIndexOf('.') + 1) as SeoFileExtension;
