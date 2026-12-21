import { createSubLocationPageSchema, updateSubLocationPageSchema } from './subLocationPage.validation';

const valid = {
  parentId: '64b7f0c2a1b2c3d4e5f60718',
  location: 'Sector 62',
  slug: 'sector-62',
  title: 'Refrigerator Service in Sector 62, Noida',
  shortDescription: 'Cooling issues, gas refill, ice buildup — sorted at your doorstep in Sector 62.',
  content: '<p>Refrigerator repair in Sector 62, Noida.</p>',
};

describe('Sub location page validation', () => {
  it('accepts an area of a location page and fills the optional fields', () => {
    const parsed = createSubLocationPageSchema.parse(valid);
    expect(parsed.status).toBe('DRAFT');
    expect(parsed.features).toEqual([]);
    expect(parsed.metaTitle).toBe('');
    expect(parsed.openGraphTags).toBe('');
  });

  it('needs its location page, the area and a clean URL', () => {
    expect(createSubLocationPageSchema.safeParse({ ...valid, parentId: undefined }).success).toBe(false);
    expect(createSubLocationPageSchema.safeParse({ ...valid, parentId: 'abc' }).success).toBe(false);
    expect(createSubLocationPageSchema.safeParse({ ...valid, location: 'S' }).success).toBe(false);
    expect(createSubLocationPageSchema.safeParse({ ...valid, slug: 'sector 62' }).success).toBe(false);
    // Nested under the location page, so words like "blogs" are fine here.
    expect(createSubLocationPageSchema.safeParse({ ...valid, slug: 'blogs' }).success).toBe(true);
  });

  it('takes the same hero, content and SEO limits as a location page', () => {
    const feature = { title: 'Same Day', subtitle: 'Service' };
    expect(createSubLocationPageSchema.safeParse({ ...valid, features: Array(5).fill(feature) }).success).toBe(false);
    expect(createSubLocationPageSchema.safeParse({ ...valid, schemaMarkup: '{not json' }).success).toBe(false);
    expect(createSubLocationPageSchema.safeParse({ ...valid, canonicalTag: 'citycalls.in/x' }).success).toBe(false);
    expect(createSubLocationPageSchema.safeParse({ ...valid, pageType: 'HOME' }).success).toBe(false);
  });

  it('an update can change just the status, never nothing', () => {
    expect(updateSubLocationPageSchema.safeParse({ status: 'PUBLISHED' }).success).toBe(true);
    expect(updateSubLocationPageSchema.safeParse({}).success).toBe(false);
  });
});
