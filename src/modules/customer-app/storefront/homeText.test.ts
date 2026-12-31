import { categoryLayoutSchema, homeTextSchema, tabsWithHeadline } from './homeText';
import { updateStorefrontConfigSchema } from './storefront.validation';

const parse = (headline: Record<string, unknown>, rest: Record<string, unknown> = {}) => homeTextSchema.safeParse({ headline, ...rest });

describe('home text', () => {
  it('fills in the app’s own look for everything left out', () => {
    expect(homeTextSchema.parse({ headline: { text: '  Experts \n at your   door ' } })).toEqual({
      placement: 'aboveSearch',
      headline: { visible: true, text: 'Experts at your door', font: 'default', size: 25, weight: 800, color: null, align: 'left', background: null, paddingV: 0, paddingH: 0, letterSpacing: -0.6 },
      supporting: { visible: false, text: '', font: 'default', size: 14, weight: 500, color: null, align: 'left', background: null, paddingV: 0, paddingH: 0, letterSpacing: 0 },
    });
    expect(categoryLayoutSchema.parse({})).toEqual({ columns: 4, style: 'card' });
  });

  it('takes every setting of the contract and nothing else', () => {
    const full = { visible: true, text: 'Namaste, we’re here 👋', font: 'baloo', size: 40, weight: 400, color: '#ffcc00', align: 'center', background: '#11223380', paddingV: 32, paddingH: 0, letterSpacing: 4 };
    expect(parse(full, { supporting: { visible: true, text: 'Same-day visits' }, placement: 'belowBanner' }).data).toMatchObject({ headline: { ...full, color: '#FFCC00' }, supporting: { visible: true, size: 14 }, placement: 'belowBanner' });
    const wrong: Record<string, unknown>[] = [
      { text: '<b>Hi</b>' }, { text: 'a < b' }, { text: 'x'.repeat(61) }, { text: '' }, { text: '   ' }, { text: 'Hi', font: 'comic' }, { text: 'Hi', size: 9 }, { text: 'Hi', size: 41 }, { text: 'Hi', weight: 900 },
      { text: 'Hi', color: 'red' }, { text: 'Hi', color: '#11223344' }, { text: 'Hi', background: 'url(x)' }, { text: 'Hi', align: 'justify' }, { text: 'Hi', paddingV: 33 }, { text: 'Hi', paddingH: -1 }, { text: 'Hi', letterSpacing: 5 }, { text: 'Hi', html: 'x' },
    ];
    for (const headline of wrong) expect([headline, parse(headline).success]).toEqual([headline, false]);
    expect(parse({ text: 'Hi' }, { placement: 'footer' }).success).toBe(false);
    // Switched off, it may be empty.
    expect(parse({ text: '', visible: false }).success).toBe(true);
    expect(categoryLayoutSchema.safeParse({ columns: 5 }).success).toBe(false);
  });

  it('can be reset, and older saves without it still pass', () => {
    expect(updateStorefrontConfigSchema.parse({ version: 1, homeText: null, categoryLayout: null })).toEqual({ version: 1, homeText: null, categoryLayout: null });
    expect(updateStorefrontConfigSchema.parse({ version: 1, searchHints: ['AC'] })).toEqual({ version: 1, searchHints: ['AC'] });
  });

  it('gives released apps the same headline through the All tab', () => {
    const homeText = homeTextSchema.parse({ headline: { text: 'New words' } });
    const brand = { id: 'clappro', headline: 'Helpers' };
    expect(tabsWithHeadline([{ id: 'all', headline: 'Old words', sections: [1] }, brand], homeText)).toEqual([{ id: 'all', headline: 'New words', sections: [1] }, brand]);
    expect(tabsWithHeadline([brand], homeText)).toEqual([{ id: 'all', label: 'All', kind: 'all', headline: 'New words', sections: [] }, brand]);
    expect(tabsWithHeadline([brand], undefined)).toEqual([brand]);
  });
});
