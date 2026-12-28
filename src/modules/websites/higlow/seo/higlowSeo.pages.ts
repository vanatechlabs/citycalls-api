// HiGlow (higlow.in) pages in Admin → SEO Manager. SEO entries share one
// collection with City Calls and Help Now, keyed by path, so HiGlow's paths are
// stored under this prefix ("/higlow-site", "/higlow-site/services/gold-facial")
// and can never clash with another website's page of the same path.
export const HIGLOW_SEO_PREFIX = '/higlow-site';

export const higlowSeoKey = (sitePath: string) => (sitePath === '/' ? HIGLOW_SEO_PREFIX : `${HIGLOW_SEO_PREFIX}${sitePath}`);

export const isHiGlowSeoKey = (pagePath: string) =>
  pagePath === HIGLOW_SEO_PREFIX || pagePath.startsWith(`${HIGLOW_SEO_PREFIX}/`);

// The pages in the website's menu. Location and sub location pages get their
// SEO from Admin → HiGlow → Location Pages / Sub Location Pages, and service
// pages build theirs from Services & Prices, so they are not listed here.
const MENU_PAGES: [string, string][] = [
  ['/', 'Home'],
  ['/about', 'About'],
  ['/services', 'Services & Prices'],
  ['/gallery', 'Gallery'],
  ['/blogs', 'Blogs'],
  ['/contact', 'Contact'],
];

export async function listHiGlowSeoPages() {
  return MENU_PAGES.map(([sitePath, name]) => ({ path: higlowSeoKey(sitePath), name: `HiGlow — ${name}` }));
}
