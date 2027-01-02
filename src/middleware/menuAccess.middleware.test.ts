import { hasAnyMenu, isExemptFromMenuAccess, menusForApiPath } from './menuAccess.middleware';

describe('Menu access API guard', () => {
  it('maps admin APIs to the menus that own them', () => {
    expect(menusForApiPath('/websites/city-calls/home-page/hero-carousel/slides/abc')).toEqual(['Website Section::Hero Carousel']);
    expect(menusForApiPath('/registrations/123/transition')).toEqual(['Service Call Section::*', 'Help Now Call Section::*']);
    expect(menusForApiPath('/ai/settings')).toEqual(['Analytics & Intelligence::AI Settings']);
    expect(menusForApiPath('/app-releases/uploads/x/part')).toEqual(['Customer App::App Updates', 'Vendor App::App Updates']);
  });

  it('leaves unmapped and personal APIs open', () => {
    expect(menusForApiPath('/files/signed-upload')).toBeNull();
    expect(menusForApiPath('/employees/me/availability')).toBeNull();
    expect(menusForApiPath('/websites-other')).toBeNull();
  });

  it('allows when the user has any listed menu, including section wildcards', () => {
    const allowed = ['Service Call Section::Home Appliance', 'Website Section::FAQ'];
    expect(hasAnyMenu(allowed, ['Service Call Section::*'])).toBe(true);
    expect(hasAnyMenu(allowed, ['Website Section::Hero Carousel'])).toBe(false);
    expect(hasAnyMenu([], ['Calls::*'])).toBe(false);
  });

  it('accepts both the old section keys and the Website Section dropdown keys', () => {
    const bg = menusForApiPath('/websites/city-calls/backgrounds/x')!;
    expect(hasAnyMenu(['Background Section::BG List'], bg)).toBe(true);
    expect(hasAnyMenu(['Website Section::BG List'], bg)).toBe(true);
    expect(hasAnyMenu(['Website Section::FAQ'], bg)).toBe(false);
    const seo = menusForApiPath('/websites/city-calls/seo/meta')!;
    expect(hasAnyMenu(['SEO Section::SEO Manager'], seo)).toBe(true);
    expect(hasAnyMenu(['Website Section::Meta List'], seo)).toBe(true);
    expect(hasAnyMenu(['Website Section::Page List'], menusForApiPath('/websites/city-calls/pages/1')!)).toBe(true);
    expect(hasAnyMenu(['Website Section::Blog List'], menusForApiPath('/websites/city-calls/blogs/1')!)).toBe(true);
  });

  it('never blocks field technicians, who only use the mobile app', () => {
    for (const role of ['EMPLOYEE', 'TECHNICIAN', 'VENDOR_TECHNICIAN', 'SUPER_ADMIN']) {
      expect(isExemptFromMenuAccess(role)).toBe(true);
    }
    for (const role of ['ADMIN', 'BRANCH_MANAGER', 'CALL_EXECUTIVE', 'VENDOR_OWNER']) {
      expect(isExemptFromMenuAccess(role)).toBe(false);
    }
  });
});
