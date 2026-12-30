import type { Area } from './areas';
import { buildAreaPage, buildCityPage, slugify, type BuiltPage } from './buildPage';
import { CITIES, correctCityTypos } from './cities';
import { DELHI_AREAS } from './delhiAreas';
import { FARIDABAD_AREAS } from './faridabadAreas';
import { GHAZIABAD_AREAS } from './ghaziabadAreas';
import { GURUGRAM_AREAS } from './gurugramAreas';
import { NOIDA_AREAS } from './noidaAreas';
import { ALL_COPY, copyFor, type ServiceCopy } from './services';
import { isHomeService } from './wording';

const AREAS: Record<string, Area[]> = { Ghaziabad: GHAZIABAD_AREAS, Noida: NOIDA_AREAS, 'Delhi NCR': DELHI_AREAS, Gurugram: GURUGRAM_AREAS, Faridabad: FARIDABAD_AREAS };

const pages: { id: string; copy: ServiceCopy; page: BuiltPage }[] = CITIES.flatMap((city, cityIndex) =>
  ALL_COPY.flatMap((copy) => {
    const parent = { slug: slugify(`${copy.repair} in ${city.name}`), title: city.name, servicePath: '/services/x' };
    return [
      { id: parent.slug, copy, page: buildCityPage(copy, city, cityIndex, '/services/x') },
      ...AREAS[city.name].map((area, i) => ({ id: `${parent.slug}/${slugify(area.name)}`, copy, page: buildAreaPage(copy, area, i, city.name, parent, slugify, city.alsoCalled) })),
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

describe('Home Cleaning and Pest Control pages', () => {
  it('say nothing about repairing an appliance', () => {
    const words = /technician|appliance|\brepairs?\b|visit and inspection|90-day|model sticker|spare part/i;
    // The kitchen page points to the chimney service for the filter and motor.
    const text = (page: BuiltPage) => JSON.stringify(page).replace('our chimney repair and cleaning service', '');
    const bad = pages.filter(({ copy, page }) => isHomeService(copy) && words.test(text(page)));
    expect(bad.map(({ id, page }) => `${id}: ${text(page).match(words)?.[0]}`)).toEqual([]);
  });

  it('speak to an office or a restaurant as a business, not as a home', () => {
    const words = /your home|at home|for homes|homes across|flat number|same-day/i;
    const bad = pages.filter(({ copy, page }) => isHomeService(copy) && copy.kind === 'business' && words.test(JSON.stringify(page)));
    expect(bad.map((p) => p.id)).toEqual([]);
  });

  it.each([
    ['Home Cleaning', 'Home Deep Cleaning'],
    ['Commercial Cleaning', 'Commercial & Office Cleaning'],
    ['Restaurant Cleaning', 'Restaurant & Cafe Cleaning'],
    ['Hotel Kitchen Cleaning', 'Restaurant & Cafe Cleaning'],
    ['Villa Cleaning', 'Villa & Bungalow Cleaning'],
    ['Farmhouse Cleaning', 'Villa & Bungalow Cleaning'],
    ['Kitchen Cleaning', 'Kitchen Deep Cleaning'],
    ['Bathroom Cleaning', 'Bathroom Deep Cleaning'],
    ['Sofa Shampooing', 'Sofa Cleaning & Shampooing'],
    ['Sofa Dry Cleaning', 'Sofa Dry Cleaning'],
    ['Carpet Cleaning', 'Carpet & Rug Cleaning'],
    ['Mattress Cleaning', 'Mattress Cleaning'],
    ['General Pest Control', 'Pest Control Services'],
    ['Termite Control', 'Termite Control & Treatment'],
    ['Cockroach Control', 'Cockroach Control & Treatment'],
    ['Mosquito Control', 'Mosquito Control & Fogging'],
    ['Bed Bug Treatment', 'Bed Bug Treatment'],
    ['Chimney Repair Services', 'Chimney Repair & Cleaning'],
  ])('%s gets its own text', (service, heading) => {
    expect(copyFor(service)?.heading).toBe(heading);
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
