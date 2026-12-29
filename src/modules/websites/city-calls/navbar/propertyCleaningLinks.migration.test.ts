import { createSeoMetaSchema } from '../seo/seoMeta.validation';
import { PROPERTY_CLEANING_PAGES, propertyCleaningSeo } from './propertyCleaningLinks.migration';

describe('Commercial / Restaurant / Villa Cleaning SEO entries', () => {
  it('pass the SEO Manager form validation with full fields', () => {
    for (const page of PROPERTY_CLEANING_PAGES) {
      const seo = propertyCleaningSeo(page);
      const parsed = createSeoMetaSchema.safeParse(seo);
      if (!parsed.success) throw new Error(`${page.path}: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
      expect(seo.metaDescription.length).toBeGreaterThan(120);
      expect(JSON.parse(seo.schemaMarkup)).toMatchObject({ '@type': 'Service', url: `https://citycalls.in${page.path}` });
      expect(seo.openGraphTags).toContain(`og:url" content="https://citycalls.in${page.path}"`);
    }
  });
});
