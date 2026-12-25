import { PHONE, VISIT_CHARGE, WARRANTY_DAYS } from '../../../../scripts/locationSeo/buildPage';
import { cityName } from '../../../../scripts/locationSeo/cities';
import { BlogModel } from '../blogs/blogs.model';
import { getPublicFooter } from '../footer/footer.service';
import { LocationPageModel } from '../location-pages/locationPage.model';
import { NavbarMenuModel } from '../navbar/navbarMenu.model';
import { NavbarServiceModel } from '../navbar/navbarService.model';
import { ServicePageModel } from '../pages/servicePage.model';
import { SeoMetaModel } from '../seo/seoMeta.model';
import { WEBSITE_URL } from '../sitemap/sitemap.service';
import { listPublishedSubLocationPaths } from '../sub-location-pages/subLocationPage.service';

// citycalls.in/llms.txt: what CityCalls does and where, for AI assistants
// (ChatGPT, Gemini, Perplexity…), in the format of llmstxt.org. Made from the
// live data, so a service, city or area added in admin is in it at once.

export const LLMS_FILE = 'llms.txt';

export interface LlmsLink {
  title: string;
  path: string;
  about?: string;
}

export interface LlmsData {
  contact: { phone: string; email: string; helpHours: string; addresses: string[] };
  menus: { name: string; services: LlmsLink[] }[];
  // areas: names, once each. areaPage: one of their pages, as an example.
  cities: { name: string; pages: LlmsLink[]; areas: string[]; areaPage?: string }[];
  blogs: LlmsLink[];
}

const link = ({ title, path, about }: LlmsLink) => `- [${title}](${WEBSITE_URL}${path === '/' ? '' : path})${about ? `: ${about.replace(/\s+/g, ' ').trim()}` : ''}`;
// "HOME APPLIANCE" → "Home Appliance"
const heading = (name: string) => (name === name.toUpperCase() ? name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : name);
const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

export function formatLlmsTxt({ contact, menus, cities, blogs }: LlmsData): string {
  const areaPage = cities.find((city) => city.areaPage)?.areaPage;
  const sections = [
    '# CityCalls',
    `> CityCalls (Citytimes India Co.) sends background-verified technicians and cleaners to homes across Delhi NCR for ${list(menus.map((menu) => heading(menu.name).toLowerCase()))} services. Cities covered: ${list(cities.map((city) => city.name))}.`,
    [
      `- Visit charge: ${VISIT_CHARGE}. The technician finds the fault and shares an estimate; work starts only after the customer agrees.`,
      `- Warranty: up to ${WARRANTY_DAYS} days on eligible repairs.`,
      '- Payment: after the work is done, by UPI, card, wallet or cash.',
      `- Hours: ${contact.helpHours}`,
      `- Book: online at ${WEBSITE_URL}/services, or call or WhatsApp ${contact.phone}`,
      `- Email: ${contact.email}`,
      ...contact.addresses.map((address) => `- Office: ${address}`),
    ].join('\n'),
    ...menus.map((menu) => `## ${heading(menu.name)} services\n\n${menu.services.map(link).join('\n')}`),
    ...cities.map((city) =>
      [
        `## CityCalls in ${city.name}`,
        city.pages.map(link).join('\n'),
        ...(city.areas.length ? [`Areas covered in ${city.name} (${city.areas.length}): ${city.areas.join(', ')}.`] : []),
      ].join('\n\n')
    ),
    ...(areaPage ? [`Areas have their own pages under the city's page for the service, e.g. ${WEBSITE_URL}${areaPage}`] : []),
    ...(blogs.length ? [`## Guides\n\n${blogs.map(link).join('\n')}`] : []),
    `## Optional\n\n${[
      '- [CityCalls Help Now](https://helpnow.citycalls.in/): house help by the hour',
      '- [CityCalls Salon](https://salon.citycalls.in/): beauty and salon services at home',
      link({ title: 'About CityCalls', path: '/about' }),
      link({ title: 'Contact', path: '/contact' }),
      link({ title: 'Terms & Conditions', path: '/terms' }),
      link({ title: 'Privacy Policy', path: '/privacy' }),
      `- [Sitemap](${WEBSITE_URL}/sitemap.xml): every page, area pages included`,
    ].join('\n')}`,
  ];
  return `${sections.join('\n\n')}\n`;
}

export async function getLlmsTxt(): Promise<string> {
  const [footer, menus, services, servicePages, metas, locationPages, areas, blogs] = await Promise.all([
    getPublicFooter(),
    NavbarMenuModel.find({ status: 'ACTIVE' }).sort({ sortOrder: 1, createdAt: 1 }).select('name').lean(),
    NavbarServiceModel.find({ status: 'ACTIVE' }).sort({ sortOrder: 1, createdAt: 1 }).select('menuId name path').lean(),
    ServicePageModel.find({ status: 'ACTIVE' }).select('navServiceId heroDescription').lean(),
    SeoMetaModel.find({ status: 'ACTIVE' }).select('pagePath metaDescription').lean(),
    LocationPageModel.find({ status: 'PUBLISHED' }).sort({ createdAt: 1 }).select('title slug location').lean(),
    listPublishedSubLocationPaths(),
    BlogModel.find({ status: 'PUBLISHED' }).sort({ publishedAt: -1 }).select('title slug').lean(),
  ]);

  const descriptions = new Map(metas.map((meta) => [meta.pagePath.toLowerCase(), meta.metaDescription]));
  const heroText = new Map(servicePages.map((page) => [page.navServiceId.toString(), page.heroDescription]));

  // Cities in the order their first page was made; areas as "Sector 2, Sector 10".
  const cities = new Map<string, LlmsData['cities'][number]>();
  for (const page of locationPages) {
    const name = cityName(page.location);
    if (!cities.has(name)) cities.set(name, { name, pages: [], areas: [] });
    cities.get(name)!.pages.push({ title: page.title, path: `/${page.slug}` });
  }
  for (const [name, city] of cities) {
    const own = areas.filter((area) => area.city === name);
    city.areas = [...new Set(own.map((area) => area.area))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    city.areaPage = own[0]?.path;
  }

  return formatLlmsTxt({
    contact: { phone: footer.phone || PHONE, email: footer.email, helpHours: footer.helpHours, addresses: footer.addresses },
    menus: menus
      .map((menu) => ({
        name: menu.name,
        services: services
          .filter((service) => service.menuId.toString() === menu._id.toString())
          .map((service) => ({
            title: service.name,
            path: service.path,
            about: descriptions.get(service.path.toLowerCase()) || heroText.get(service._id.toString()),
          })),
      }))
      .filter((menu) => menu.services.length > 0),
    cities: [...cities.values()],
    blogs: blogs.map((blog) => ({ title: blog.title, path: `/blogs/${blog.slug}` })),
  });
}
