import { buildCityPage, slugify } from '../../../../scripts/locationSeo/buildPage';
import { copyFor } from '../../../../scripts/locationSeo/services';
import { createLocationPageSchema } from '../location-pages/locationPage.validation';
import { cityCardsDefault } from './cityCards.defaults';
import { matchCity } from './cityCards.service';
import { cityCardsSchema } from './cityCards.validation';

const city = { name: 'Meerut', image: '', imageAlt: '', active: true };

describe('City cards', () => {
  it('accepts the defaults and a city without a photo', () => {
    const content = cityCardsDefault();
    expect(cityCardsSchema.safeParse(content).success).toBe(true);
    expect(cityCardsSchema.safeParse({ ...content, cities: [...content.cities, city] }).success).toBe(true);
  });

  it('needs a name and refuses the same city twice, in any letter case', () => {
    const content = cityCardsDefault();
    expect(cityCardsSchema.safeParse({ ...content, cities: [{ ...city, name: ' ' }] }).success).toBe(false);
    expect(cityCardsSchema.safeParse({ ...content, cities: [city, { ...city, name: 'meerut' }] }).success).toBe(false);
  });

  it('matches a page to its city, preferring the exact name', () => {
    const { cities } = cityCardsDefault();
    expect(matchCity(cities, 'NOIDA')?.name).toBe('Noida');
    expect(matchCity(cities, 'Delhi')?.name).toBe('Delhi NCR');
    expect(matchCity([...cities, { ...city, name: 'Delhi' }], 'delhi')?.name).toBe('Delhi');
    expect(matchCity(cities, 'Greater Noida')).toBeUndefined();
    expect(matchCity(cities, 'Noida Extension')).toBeUndefined();
    expect(matchCity(cities, 'Meerut')).toBeUndefined();
  });

  it('builds a valid page for a city, even with the longest name allowed', () => {
    for (const service of ['AC Service', 'Refrigerator Service', 'Washing Machine Service', 'Microwave Service', 'Geyser Service', 'RO Service', 'Chimney Service']) {
      const copy = copyFor(service);
      if (!copy) throw new Error(`No text for ${service}`);
      for (const name of ['Meerut', 'A'.repeat(60)]) {
        const page = {
          pageType: 'SERVICE',
          navServiceId: '64b000000000000000000001',
          location: name,
          slug: slugify(`${service} in ${name}`),
          ...buildCityPage(copy, { name, intro: '', areas: [] }, 0, '/services/x'),
          status: 'PUBLISHED',
        };
        const result = createLocationPageSchema.safeParse(page);
        expect(result.success ? [] : result.error.issues.map((i) => `${service} ${i.path.join('.')}: ${i.message}`)).toEqual([]);
      }
    }
  });
});
