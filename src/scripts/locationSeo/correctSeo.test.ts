import { seoCorrections } from './correctSeo';

const page = (fields: object) => ({ slug: 'sofa-shampooing-in-noida', pageType: 'SERVICE', serviceName: 'Sofa Shampooing', location: 'Noida', ...fields });
const automatic = (service: string, city: string) => ({
  metaDescription: `Book ${service} in ${city} with CityCalls. Verified experts, same-day doorstep service, transparent pricing and a 90-day warranty.`,
  metaKeywords: `${service} in ${city}, ${service} near me, best ${service} ${city}, citycalls ${city}`.toLowerCase(),
});

describe('seoCorrections', () => {
  it('leaves what the team wrote alone', () => {
    const written = { title: 'Sofa Cleaning in Noida', metaTitle: 'Sofa Cleaning in Noida | At Home | CityCalls', metaDescription: 'Book sofa cleaning at home in Noida.', metaKeywords: 'sofa cleaning noida, sofa wash noida' };
    expect(seoCorrections(page(written))).toEqual({});
  });

  it('corrects slips of the pen', () => {
    const slips = { metaKeywords: 'sofa cleaning', title: 'Sofa Cleaning in Noida | Shampoo – CityCalls', metaTitle: 'ofa Deep Cleaning in noida |', metaDescription: '• Book sofa cleaning in NOIDA. See citycalls.in/sofa-in-noida' };
    expect(seoCorrections(page(slips))).toEqual({
      title: 'Sofa Cleaning in Noida',
      metaTitle: 'Sofa Deep Cleaning in Noida',
      metaDescription: 'Book sofa cleaning in Noida. See citycalls.in/sofa-in-noida',
    });
  });

  it("drops the site's name from a title too long for Google", () => {
    const written = { metaDescription: 'Book now.', metaKeywords: 'tv repair' };
    expect(seoCorrections(page({ ...written, metaTitle: 'TV Repair in Noida | LED & Smart TV Repair at Home | CityCalls' }))).toEqual({ metaTitle: 'TV Repair in Noida | LED & Smart TV Repair at Home' });
    expect(seoCorrections(page({ ...written, metaTitle: 'TV Repair in Noida | At Home | CityCalls' }))).toEqual({});
  });

  it('puts commas in keywords pasted from a spreadsheet', () => {
    expect(seoCorrections(page({ metaDescription: 'Book now.', metaKeywords: 'Sofa Cleaning Noida\tSofa Wash\nSofa Shampoo' }))).toEqual({ metaKeywords: 'Sofa Cleaning Noida, Sofa Wash, Sofa Shampoo' });
  });

  it("replaces the admin form's automatic description and keywords, once", () => {
    const saved = page({ ...automatic('sofa shampooing', 'Noida'), metaTitle: 'Sofa Shampooing in Noida | CityCalls' });
    const changes = seoCorrections(saved);
    expect(Object.keys(changes).sort()).toEqual(['metaDescription', 'metaKeywords']);
    expect(changes.metaDescription).toMatch(/^Need sofa cleaning in Noida\?/);
    expect(changes.metaKeywords).toContain('sofa cleaning service in noida');
    expect(seoCorrections({ ...saved, ...changes })).toEqual({});
  });

  it('writes no service text on a home page or for an unknown service', () => {
    expect(seoCorrections(page({ pageType: 'HOME', ...automatic('home services', 'Noida') }))).toEqual({});
    expect(seoCorrections(page({ serviceName: 'Car Wash', ...automatic('car wash', 'Noida') }))).toEqual({});
  });
});
