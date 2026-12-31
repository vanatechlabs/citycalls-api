import { createThemeSchema, updateThemeSchema } from './storefront.validation';
import { MAX_THEME_ITEMS, STORE_EFFECTS, STORE_THEME_BASES } from './storefront.model';

// The festival calendar in admin (storefrontPresets.ts) schedules these looks
// straight from its presets, and the app draws every effect
// (customer-mobile festive_effects.dart) — all three lists must agree.
describe('festival themes', () => {
  const festival = (base: string, effects: string[]) => createThemeSchema.safeParse({
    key: `${base}-2027`,
    name: `${base} 2027`,
    base,
    effects,
    festive: true,
    startsAt: '2027-10-26T00:00:00+05:30',
    endsAt: '2027-11-01T23:59:00+05:30',
  });

  it('accepts every Indian festival look with its effects', () => {
    expect(festival('eid', ['crescent', 'lanterns', 'stars']).success).toBe(true);
    expect(festival('sankranti', ['kites']).success).toBe(true);
    expect(festival('diwali', ['fireworks', 'fairyLights', 'diyas']).success).toBe(true);
    expect(festival('holi', ['gulal', 'confetti']).success).toBe(true);
    expect(festival('rakhi', ['hearts', 'sparkles']).success).toBe(true);
    for (const base of ['janmashtami', 'ganesh', 'onam', 'navratri', 'shivratri', 'ramnavami', 'dussehra', 'karwachauth', 'chhath', 'gurunanak']) {
      expect(festival(base, ['petals', 'garland', 'balloons']).success).toBe(true);
    }
  });

  it('allows all effects together but nothing unknown', () => {
    expect(festival('newyear', [...STORE_EFFECTS]).success).toBe(true);
    expect(festival('newyear', ['laser']).success).toBe(false);
    expect(festival('pongal', []).success).toBe(false);
  });

  it('lists 19 festivals besides the three everyday looks', () => {
    expect(STORE_THEME_BASES.filter((base) => !['classic', 'clappro', 'higlow'].includes(base))).toHaveLength(19);
    expect(STORE_EFFECTS).toHaveLength(16);
  });

  it('takes 3D items and characters, built-in or uploaded, and fills in the rest', () => {
    const withItems = (items: unknown[]) => createThemeSchema.safeParse({ key: 'diwali-2027', name: 'Diwali 2027', base: 'diwali', items });
    const saved = withItems([
      { image: 'assets/images/logo.png' },
      { image: 'https://res.cloudinary.com/demo/hero.gif', spot: 'corner', motion: 'spin', size: 'lg' },
      { image: '/uploads/x/hero.webp', spot: 'header' },
    ]);
    expect(saved.success).toBe(true);
    expect(saved.data?.items[0]).toEqual({ image: 'assets/images/logo.png', spot: 'stage', motion: 'float', size: 'md' });
    expect(withItems([{ image: 'javascript:alert(1)' }]).success).toBe(false);
    expect(withItems([{ image: 'assets/images/logo.png', motion: 'explode' }]).success).toBe(false);
    expect(withItems(Array.from({ length: MAX_THEME_ITEMS + 1 }, () => ({ image: 'assets/images/logo.png' }))).success).toBe(false);
    // A partial save (e.g. "make everyday") must not wipe the items.
    expect(updateThemeSchema.parse({ isDefault: true })).toEqual({ isDefault: true });
  });
});
