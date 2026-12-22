import DEFAULTS from './higlowContent.defaults.json';
import { sectionSchema } from './higlowContent.schema';
import { HIGLOW_SECTIONS, sectionSpec } from './higlowContent.spec';

const defaults = DEFAULTS as Record<string, Record<string, unknown>>;

describe('HiGlow content', () => {
  it('has defaults for every section, and every default passes its own section spec', () => {
    for (const spec of HIGLOW_SECTIONS) {
      const result = sectionSchema(spec).safeParse(defaults[spec.key]);
      if (!result.success) throw new Error(`${spec.key}: ${result.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
    }
    expect(Object.keys(defaults).sort()).toEqual(HIGLOW_SECTIONS.map((s) => s.key).sort());
  });

  it('rejects unknown fields and missing required ones', () => {
    const spec = sectionSpec('cta')!;
    expect(sectionSchema(spec).safeParse({ ...defaults.cta, extra: 1 }).success).toBe(false);
    expect(sectionSchema(spec).safeParse({ ...defaults.cta, heading: '' }).success).toBe(false);
  });

  it('rejects duplicate service slugs and bad slugs', () => {
    const spec = sectionSpec('catalog')!;
    const catalog = structuredClone(defaults.catalog) as { categories: { services: { slug: string }[]; slug: string }[] };
    catalog.categories[1].services[0].slug = catalog.categories[0].services[0].slug;
    const dup = sectionSchema(spec).safeParse(catalog);
    expect(dup.success).toBe(false);
    expect(dup.success ? '' : dup.error.issues[0].message).toMatch(/used twice/);

    const bad = structuredClone(defaults.catalog) as typeof catalog;
    bad.categories[0].slug = 'Hair Care';
    expect(sectionSchema(spec).safeParse(bad).success).toBe(false);
  });

  it('rejects the same area twice in one city', () => {
    const spec = sectionSpec('subLocations')!;
    const content = structuredClone(defaults.subLocations) as { areas: unknown[] };
    content.areas.push(content.areas[0]);
    expect(sectionSchema(spec).safeParse(content).success).toBe(false);
  });
});
