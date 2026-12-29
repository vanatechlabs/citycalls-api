import { z } from 'zod';
import { FieldSpec, SectionSpec } from './higlowContent.spec';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LINK_OK = (href: string) => href.startsWith('/') || href.startsWith('#') || /^https?:\/\//i.test(href);

function fieldSchema(field: FieldSpec): z.ZodTypeAny {
  switch (field.type) {
    case 'text':
    case 'textarea': {
      let s = z.string().trim().max(field.max ?? 300);
      if (field.key === 'slug') s = s.regex(SLUG, 'Use lowercase letters, numbers and hyphens only');
      return field.required ? s.min(1, `${field.label} is required`) : s;
    }
    case 'number':
      return z.number().finite().min(field.min ?? 0).max(field.max ?? 1_000_000_000);
    case 'boolean':
      return z.boolean();
    case 'image':
      return z.string().trim().max(1000);
    case 'select':
      return z.enum(field.options.map((o) => o.value) as [string, ...string[]]);
    case 'ref':
      return field.optional ? z.string().trim().max(120) : z.string().trim().min(1, `Choose a ${field.label.toLowerCase()}`).max(120);
    case 'strings':
      return z.array(z.string().trim().min(1).max(field.max ?? 200)).max(field.maxItems ?? 50);
    case 'list':
      return z.array(objectSchema(field.fields)).max(field.maxItems ?? 100);
  }
}

function objectSchema(fields: FieldSpec[]) {
  return z.object(Object.fromEntries(fields.map((f) => [f.key, fieldSchema(f)]))).strict();
}

type Issue = { path: (string | number)[]; message: string };

// Slugs that must be unique (they're page URLs or booking keys).
function duplicates(values: string[]) {
  const seen = new Set<string>();
  return values.filter((v) => (seen.has(v) ? true : (seen.add(v), false)));
}

function crossChecks(key: string, content: Record<string, unknown>): Issue[] {
  const issues: Issue[] = [];
  if (key === 'catalog') {
    const categories = content.categories as { slug: string; services: { slug: string }[] }[];
    for (const dup of duplicates(categories.map((c) => c.slug))) issues.push({ path: ['categories'], message: `Category slug "${dup}" is used twice` });
    for (const dup of duplicates(categories.flatMap((c) => c.services.map((s) => s.slug)))) {
      issues.push({ path: ['categories'], message: `Service slug "${dup}" is used twice` });
    }
  }
  if (key === 'locations') {
    const cities = content.cities as { slug: string }[];
    for (const dup of duplicates(cities.map((c) => c.slug))) issues.push({ path: ['cities'], message: `City slug "${dup}" is used twice` });
  }
  if (key === 'settings') {
    const links = content.exploreLinks as { href: string }[];
    links.forEach((link, i) => {
      if (!LINK_OK(link.href)) issues.push({ path: ['exploreLinks', i, 'href'], message: 'Link must start with /, # or https://' });
    });
    if (!(content.addresses as string[]).length) issues.push({ path: ['addresses'], message: 'Add at least one address' });
  }
  if (key === 'subLocations') {
    const areas = content.areas as { city: string; slug: string }[];
    for (const dup of duplicates(areas.map((a) => `${a.city}/${a.slug}`))) issues.push({ path: ['areas'], message: `Area "${dup}" is used twice` });
  }
  return issues;
}

// The section's content checked against its spec (unknown keys rejected).
export function sectionSchema(spec: SectionSpec) {
  return objectSchema(spec.fields).superRefine((content, ctx) => {
    for (const issue of crossChecks(spec.key, content)) ctx.addIssue({ code: 'custom', ...issue });
  });
}
