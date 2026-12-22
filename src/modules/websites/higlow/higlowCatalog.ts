// HiGlow (beauty & salon by CityCalls, higlow.in) service menu with prices.
// Bookings are always priced from here — the website's copy of this list
// (nextsalon src/data/services.ts) is only for showing it, so keep the slugs
// and prices of both in step.

export const HIGLOW_CATEGORIES = [
  { slug: 'hair', name: 'Hair Care & Styling' },
  { slug: 'hair-spa', name: 'Hair Spa' },
  { slug: 'skin', name: 'Facials & Skin Care' },
  { slug: 'makeup', name: 'Makeup & Bridal' },
  { slug: 'waxing', name: 'Waxing' },
  { slug: 'threading', name: 'Threading, Brows & Lashes' },
  { slug: 'nails', name: 'Manicure, Pedicure & Nails' },
  { slug: 'body', name: 'Body Care' },
  { slug: 'packages', name: 'Packages & Combos' },
  { slug: 'at-home', name: 'Salon at Home' },
] as const;

export type HiGlowCategorySlug = (typeof HIGLOW_CATEGORIES)[number]['slug'];

export interface HiGlowService {
  slug: string;
  name: string;
  category: HiGlowCategorySlug;
  // Rupees, and about how long it takes in minutes.
  price: number;
  duration: number;
  // Done at the customer's home only (no salon visit option).
  atHome?: boolean;
}

const service = (category: HiGlowCategorySlug, slug: string, name: string, price: number, duration: number, atHome?: boolean): HiGlowService =>
  ({ slug, name, category, price, duration, ...(atHome && { atHome }) });

export const HIGLOW_SERVICES: HiGlowService[] = [
  service('hair', 'haircut-styling', 'Haircut & Styling', 499, 45),
  service('hair', 'hair-wash-blow-dry', 'Hair Wash & Blow Dry', 399, 30),
  service('hair', 'hair-styling', 'Hair Styling', 599, 40),
  service('hair', 'hairstyling-for-events', 'Hairstyling for Events', 1499, 60),
  service('hair', 'head-massage', 'Head Massage', 399, 30),
  service('hair', 'hair-coloring', 'Hair Coloring', 1499, 90),
  service('hair', 'global-hair-color', 'Global Hair Color', 2999, 120),
  service('hair', 'root-touch-up', 'Root Touch-Up', 999, 60),
  service('hair', 'hair-straightening', 'Hair Straightening', 3999, 180),
  service('hair', 'hair-smoothening', 'Hair Smoothening', 3499, 180),
  service('hair', 'keratin-treatment', 'Keratin Treatment', 4499, 180),
  service('hair', 'hair-rebonding', 'Hair Rebonding', 4999, 210),
  service('hair', 'hair-treatment', 'Hair Treatment', 1499, 60),
  service('hair', 'anti-dandruff-treatment', 'Anti-Dandruff Treatment', 999, 45),
  service('hair', 'hair-fall-treatment', 'Hair Fall Treatment', 1199, 45),
  service('hair', 'hair-botox-treatment', 'Hair Botox Treatment', 4999, 150),
  service('hair', 'premium-hair-botox-treatment', 'Premium Hair Botox Treatment', 6999, 180),

  service('hair-spa', 'hair-spa', 'Hair Spa', 999, 60),
  service('hair-spa', 'basic-hair-spa', 'Basic Hair Spa', 799, 45),
  service('hair-spa', 'premium-hair-spa', 'Premium Hair Spa', 1499, 75),
  service('hair-spa', 'deep-conditioning-hair-spa', 'Deep Conditioning Hair Spa', 1799, 75),

  service('skin', 'facial', 'Facial', 999, 60),
  service('skin', 'cleanup', 'Cleanup', 599, 40),
  service('skin', 'skin-cleanup', 'Skin Cleanup', 699, 45),
  service('skin', 'fruit-facial', 'Fruit Facial', 899, 60),
  service('skin', 'pearl-facial', 'Pearl Facial', 1199, 60),
  service('skin', 'gold-facial', 'Gold Facial', 1499, 70),
  service('skin', 'diamond-facial', 'Diamond Facial', 1799, 75),
  service('skin', 'hydrating-facial', 'Hydrating Facial', 1499, 60),
  service('skin', 'acne-facial', 'Acne Facial', 1399, 60),
  service('skin', 'anti-ageing-facial', 'Anti-Ageing Facial', 1999, 75),
  service('skin', 'bridal-facial', 'Bridal Facial', 2499, 90),
  service('skin', 'back-facial', 'Back Facial', 1199, 45),
  service('skin', 'skin-polishing', 'Skin Polishing', 1999, 60),
  service('skin', 'de-tan-treatment', 'De-Tan Treatment', 699, 40),
  service('skin', 'bleach', 'Bleach', 399, 25),
  service('skin', 'face-bleach', 'Face Bleach', 299, 20),
  service('skin', 'bridal-skin-care', 'Bridal Skin Care', 3999, 120),

  service('makeup', 'makeup', 'Makeup', 1999, 60),
  service('makeup', 'party-makeup', 'Party Makeup', 2499, 75),
  service('makeup', 'engagement-makeup', 'Engagement Makeup', 5999, 120),
  service('makeup', 'reception-makeup', 'Reception Makeup', 7999, 120),
  service('makeup', 'hd-makeup', 'HD Makeup', 8999, 120),
  service('makeup', 'airbrush-makeup', 'Airbrush Makeup', 11999, 150),
  service('makeup', 'bridal-makeup', 'Bridal Makeup', 14999, 180),
  service('makeup', 'saree-draping', 'Saree Draping', 499, 20),

  service('waxing', 'waxing', 'Waxing', 599, 45),
  service('waxing', 'face-waxing', 'Face Waxing', 299, 20),
  service('waxing', 'underarm-waxing', 'Underarm Waxing', 149, 10),
  service('waxing', 'half-arms-waxing', 'Half Arms Waxing', 249, 15),
  service('waxing', 'full-arms-waxing', 'Full Arms Waxing', 399, 20),
  service('waxing', 'half-legs-waxing', 'Half Legs Waxing', 349, 20),
  service('waxing', 'full-legs-waxing', 'Full Legs Waxing', 599, 30),
  service('waxing', 'full-body-waxing', 'Full Body Waxing', 1999, 90),
  service('waxing', 'rica-waxing', 'Rica Waxing', 999, 45),
  service('waxing', 'chocolate-waxing', 'Chocolate Waxing', 899, 45),

  service('threading', 'threading', 'Threading', 99, 15),
  service('threading', 'eyebrow-threading', 'Eyebrow Threading', 49, 10),
  service('threading', 'upper-lip-threading', 'Upper Lip Threading', 39, 5),
  service('threading', 'chin-threading', 'Chin Threading', 39, 5),
  service('threading', 'full-face-threading', 'Full Face Threading', 249, 25),
  service('threading', 'eyebrow-shaping', 'Eyebrow Shaping', 149, 15),
  service('threading', 'eyelash-lift', 'Eyelash Lift', 1999, 60),
  service('threading', 'eyelash-extensions', 'Eyelash Extensions', 2999, 90),

  service('nails', 'manicure', 'Manicure', 499, 40),
  service('nails', 'pedicure', 'Pedicure', 599, 45),
  service('nails', 'manicure-pedicure', 'Manicure & Pedicure', 999, 80),
  service('nails', 'spa-manicure', 'Spa Manicure', 799, 50),
  service('nails', 'spa-pedicure', 'Spa Pedicure', 999, 60),
  service('nails', 'gel-manicure', 'Gel Manicure', 999, 60),
  service('nails', 'nail-extension', 'Nail Extension', 1499, 90),
  service('nails', 'nail-art', 'Nail Art', 499, 30),
  service('nails', 'nail-removal', 'Nail Removal', 299, 20),

  service('body', 'body-polishing', 'Body Polishing', 2999, 90),
  service('body', 'body-scrub', 'Body Scrub', 1499, 60),
  service('body', 'body-spa', 'Body Spa', 2499, 90),
  service('body', 'body-bleach', 'Body Bleach', 1499, 60),

  service('packages', 'basic-beauty-package', 'Basic Beauty Package', 1299, 120),
  service('packages', 'glow-glam-package', 'Glow & Glam Package', 2499, 150),
  service('packages', 'party-ready-package', 'Party Ready Package', 3499, 180),
  service('packages', 'hair-beauty-combo', 'Hair & Beauty Combo', 1999, 150),
  service('packages', 'skin-care-combo', 'Skin Care Combo', 1799, 120),
  service('packages', 'nail-care-combo', 'Nail Care Combo', 1299, 100),
  service('packages', 'full-body-care-package', 'Full Body Care Package', 4999, 240),
  service('packages', 'complete-salon-package', 'Complete Salon Package', 5999, 300),
  service('packages', 'pre-bridal-package', 'Pre-Bridal Package', 9999, 360),
  service('packages', 'bridal-beauty-package', 'Bridal Beauty Package', 19999, 420),
  service('packages', 'monthly-beauty-membership', 'Monthly Beauty Membership', 2999, 120),

  service('at-home', 'womens-salon-at-home', "Women's Salon at Home", 999, 90, true),
  service('at-home', 'premium-salon-at-home', 'Premium Salon at Home', 1999, 120, true),
  service('at-home', 'luxury-beauty-at-home', 'Luxury Beauty at Home', 3499, 150, true),
];

export const HIGLOW_SERVICE_SLUGS = HIGLOW_SERVICES.map((s) => s.slug) as [string, ...string[]];

const BY_SLUG = new Map(HIGLOW_SERVICES.map((s) => [s.slug, s]));
export const higlowServiceBySlug = (slug: string) => BY_SLUG.get(slug);

export const higlowCategoryName = (slug: HiGlowCategorySlug) => HIGLOW_CATEGORIES.find((c) => c.slug === slug)?.name ?? slug;

// The menu as the website and admin show it: categories with their services.
export function publicHiGlowCatalog() {
  return HIGLOW_CATEGORIES.map((category) => ({
    ...category,
    services: HIGLOW_SERVICES.filter((s) => s.category === category.slug).map(({ slug, name, price, duration, atHome }) => ({
      slug, name, price, duration, atHome: Boolean(atHome),
    })),
  }));
}
