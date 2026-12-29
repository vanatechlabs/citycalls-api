import { PROPERTY_CLEANING_PAGES } from './propertyCleaningPages.migration';

describe('Commercial / Restaurant / Villa Cleaning pages for Admin → Pages', () => {
  it('pass the Add Page form validation, one per page', () => {
    // (parsing happens on import: a bad page would throw there)
    expect(PROPERTY_CLEANING_PAGES.map((p) => p.slug)).toEqual(['commercial-cleaning', 'restaurant-cleaning', 'villa-cleaning']);
    for (const page of PROPERTY_CLEANING_PAGES) {
      expect(page.heroTitle).not.toContain('\n');
      expect(page.heroTitle).toContain(page.heroHighlight);
      expect(page.status).toBe('ACTIVE');
    }
  });
});
