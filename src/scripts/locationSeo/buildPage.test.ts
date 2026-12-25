import type { Area } from './areas';
import { buildAreaPage, buildCityPage, slugify, type BuiltPage } from './buildPage';
import { CITIES, correctCityTypos } from './cities';
import { DELHI_AREAS } from './delhiAreas';
import { FARIDABAD_AREAS } from './faridabadAreas';
import { GHAZIABAD_AREAS } from './ghaziabadAreas';
import { GURUGRAM_AREAS } from './gurugramAreas';
import { NOIDA_AREAS } from './noidaAreas';
import { SERVICE_COPY } from './services';

const AREAS: Record<string, Area[]> = { Ghaziabad: GHAZIABAD_AREAS, Noida: NOIDA_AREAS, 'Delhi NCR': DELHI_AREAS, Gurugram: GURUGRAM_AREAS, Faridabad: FARIDABAD_AREAS };

const pages: { id: string; page: BuiltPage }[] = CITIES.flatMap((city, cityIndex) =>
  SERVICE_COPY.flatMap((copy) => {
    const parent = { slug: slugify(`${copy.repair} in ${city.name}`), title: city.name, servicePath: '/services/x' };
    return [
      { id: parent.slug, page: buildCityPage(copy, city, cityIndex, '/services/x') },
      ...AREAS[city.name].map((area, i) => ({ id: `${parent.slug}/${slugify(area.name)}`, page: buildAreaPage(copy, area, i, city.name, parent, slugify, city.alsoCalled) })),
    ];
  })
);

describe('seeded location pages', () => {
  it('have search tags of a length Google shows', () => {
    const bad = pages.filter(({ page }) => page.metaTitle.length > 60 || page.metaDescription.length < 70 || page.metaDescription.length > 160 || !page.metaKeywords || page.metaKeywords.length > 500);
    expect(bad.map((p) => p.id)).toEqual([]);
  });
  it('have a title, description and URL no other page has', () => {
    for (const key of ['metaTitle', 'metaDescription', 'title'] as const) expect(new Set(pages.map(({ page }) => page[key])).size).toBe(pages.length);
    expect(new Set(pages.map((p) => p.id)).size).toBe(pages.length);
  });
  it('answer at least four questions, none twice, with every place filled in', () => {
    const bad = pages.filter(({ page }) => {
      const questions = [...page.content.matchAll(/<h3>(.*?)<\/h3>/g)].map((m) => m[1]);
      return questions.length < 4 || new Set(questions).size !== questions.length || JSON.stringify(page).includes('{place}') || page.content.includes('undefined');
    });
    expect(bad.map((p) => p.id)).toEqual([]);
  });
});

describe('correctCityTypos', () => {
  it('corrects a misspelt city and keeps small letters in keywords', () => {
    expect(correctCityTypos('Chimney Repair Services in Gaziabad | CityCalls')).toBe('Chimney Repair Services in Ghaziabad | CityCalls');
    expect(correctCityTypos('termite control in delh, citycalls delh')).toBe('termite control in delhi, citycalls delhi');
  });

  it('leaves web addresses and right spellings alone', () => {
    for (const text of ['https://citycalls.in/termite-control-in-delh#faq', '/gaziabad/x', 'delh-road', 'Delhi NCR', 'Ghaziabad']) {
      expect(correctCityTypos(text)).toBe(text);
    }
  });
});
