import DEFAULTS from './higlowContent.defaults.json';
import { sectionSchema } from './higlowContent.schema';
import { upgradeSaved } from './higlowContent.service';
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

  it('checks the footer links and needs at least one address', () => {
    const schema = sectionSchema(sectionSpec('settings')!);
    const footer = defaults.settings;
    expect(schema.safeParse({ ...footer, exploreLinks: [{ label: 'Offers', href: '/offers' }, { label: 'Insta', href: 'https://instagram.com/x' }] }).success).toBe(true);
    expect(schema.safeParse({ ...footer, exploreLinks: [{ label: 'Offers', href: 'offers' }] }).success).toBe(false);
    expect(schema.safeParse({ ...footer, exploreLinks: [{ label: '', href: '/offers' }] }).success).toBe(false);
    expect(schema.safeParse({ ...footer, addresses: [] }).success).toBe(false);
    expect(schema.safeParse({ ...footer, addresses: ['A', 'B', 'C', 'D', 'E'] }).success).toBe(false);
  });

  it('turns an old one-box footer address into a list, one address per line', () => {
    const saved = { phone: '1', address: 'Raj Nagar, Ghaziabad, Uttar Pradesh 201002.\n\n\n\nFirst Floor, A 24,  Sector 63, Noida\n' };
    expect(upgradeSaved('settings', saved)).toEqual({
      phone: '1',
      addresses: ['Raj Nagar, Ghaziabad, Uttar Pradesh 201002.', 'First Floor, A 24, Sector 63, Noida'],
    });
    const current = { addresses: ['X'] };
    expect(upgradeSaved('settings', current)).toBe(current);
    expect(upgradeSaved('cta', { address: 'kept' })).toEqual({ address: 'kept' });
  });
});
