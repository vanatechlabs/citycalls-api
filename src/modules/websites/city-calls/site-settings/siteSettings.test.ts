import { DEFAULT_SITE_SETTINGS, siteSettingsSchema, siteSettingsUpdateSchema } from './siteSettings';

describe('Site settings validation', () => {
  it('the website starts with the see-through navbar and the Google rating', () => {
    expect(DEFAULT_SITE_SETTINGS).toEqual({ solidNavbar: false, googleRating: 4.9, googleReviewCount: 229 });
    expect(siteSettingsSchema.safeParse(DEFAULT_SITE_SETTINGS).success).toBe(true);
  });

  it('takes only a true/false switch', () => {
    expect(siteSettingsUpdateSchema.parse({ solidNavbar: true })).toEqual({ solidNavbar: true });
    expect(siteSettingsUpdateSchema.safeParse({ solidNavbar: 'yes' }).success).toBe(false);
    expect(siteSettingsUpdateSchema.safeParse({}).success).toBe(false);
    expect(siteSettingsUpdateSchema.safeParse({ solidNavbar: true, theme: 'dark' }).success).toBe(false);
  });

  it('takes a rating from 1 to 5 with one decimal, and a whole number of reviews', () => {
    expect(siteSettingsUpdateSchema.parse({ googleRating: 4.8, googleReviewCount: 240 })).toEqual({ googleRating: 4.8, googleReviewCount: 240 });
    for (const googleRating of [0, 5.1, 4.85, '4.9']) expect(siteSettingsUpdateSchema.safeParse({ googleRating }).success).toBe(false);
    for (const googleReviewCount of [-1, 2.5]) expect(siteSettingsUpdateSchema.safeParse({ googleReviewCount }).success).toBe(false);
  });
});
