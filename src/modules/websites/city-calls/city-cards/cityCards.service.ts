import { ActorSnapshot } from '../../../../lib/actor';
import { AppError, NotFoundError } from '../../../../lib/errors';
import { buildCityPage, slugify } from '../../../../scripts/locationSeo/buildPage';
import { cityText } from '../../../../scripts/locationSeo/cities';
import { copyFor } from '../../../../scripts/locationSeo/services';
import { LocationPageModel } from '../location-pages/locationPage.model';
import { createLocationPage } from '../location-pages/locationPage.service';
import { createLocationPageSchema } from '../location-pages/locationPage.validation';
import { NavbarMenuModel } from '../navbar/navbarMenu.model';
import { NavbarServiceModel } from '../navbar/navbarService.model';
import { cityCardsDefault } from './cityCards.defaults';
import { CITY_CARDS_KEY, CityCardsModel } from './cityCards.model';
import { CityCardsContent } from './cityCards.validation';

const clean = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
const cleanPath = (path: string) => path.replace(/\/+$/, '').toLowerCase();

// Which card a location page belongs to: the city of the same name, else one
// that only adds a word ("Delhi" pages under a "Delhi NCR" card). The website
// matches the same way (citycalls_frontend lib/api/cityCards.ts).
export function matchCity<T extends { name: string }>(cities: T[], location: string): T | undefined {
  const place = clean(location);
  return cities.find((c) => clean(c.name) === place) ?? cities.find((c) => clean(c.name).startsWith(`${place} `));
}

export async function getPublicCityCards(): Promise<CityCardsContent> {
  const doc = await CityCardsModel.findOne({ key: CITY_CARDS_KEY }).select('content').lean();
  return { ...cityCardsDefault(), ...((doc?.content as Partial<CityCardsContent> | undefined) ?? {}) };
}

// Every service of the Navbar List, menu by menu: each one's page shows the city cards.
async function menuServices() {
  const menus = await NavbarMenuModel.find({ status: 'ACTIVE' }).sort({ sortOrder: 1, createdAt: 1 }).select('name').lean();
  const services = await NavbarServiceModel.find({ menuId: { $in: menus.map((m) => m._id) }, status: 'ACTIVE' }).sort({ sortOrder: 1, createdAt: 1 }).select('menuId name path').lean();
  return menus.flatMap((menu) => services.filter((s) => s.menuId.equals(menu._id)).map((s) => ({ ...s, menuName: menu.name })));
}

export interface CityPageStatus {
  menuName: string;
  serviceName: string;
  // Null when the city has no page for this service yet, so no card shows there.
  page: { _id: string; slug: string; status: string } | null;
}

// For each city, its page (or none) for every service; and the
// cities that have published pages but no card (new, or a misspelt name).
async function cityPages(cities: CityCardsContent['cities']) {
  const services = await menuServices();
  const pages = await LocationPageModel.find({ pageType: 'SERVICE' }).select('location servicePath slug status').lean();
  const paths = new Set(services.map((s) => cleanPath(s.path)));
  const byCity = new Map<string, typeof pages>();
  const unlisted = new Map<string, string>();
  for (const page of pages) {
    const city = matchCity(cities, page.location);
    if (city) byCity.set(city.name, [...(byCity.get(city.name) ?? []), page]);
    else if (page.status === 'PUBLISHED' && paths.has(cleanPath(page.servicePath))) unlisted.set(clean(page.location), page.location.trim());
  }
  const pagesOf: Record<string, CityPageStatus[]> = Object.fromEntries(
    cities.map((city) => [
      city.name,
      services.map((service) => {
        const found = (byCity.get(city.name) ?? []).filter((p) => cleanPath(p.servicePath) === cleanPath(service.path));
        const page = found.find((p) => p.status === 'PUBLISHED') ?? found[0];
        return { menuName: service.menuName, serviceName: service.name, page: page ? { _id: page._id.toString(), slug: page.slug, status: page.status } : null };
      }),
    ])
  );
  return { pages: pagesOf, unlisted: [...unlisted.values()].sort() };
}

// Saved section (or the website's current one until first saved) and which
// pages each city has. Read-only: opening the admin page never writes.
export async function getCityCards() {
  const doc = await CityCardsModel.findOne({ key: CITY_CARDS_KEY }).lean();
  const content = { ...cityCardsDefault(), ...((doc?.content as Partial<CityCardsContent> | undefined) ?? {}) };
  return { _id: doc?._id.toString() ?? null, ...content, ...(await cityPages(content.cities)), saved: !!doc, updatedBy: doc?.updatedBy ?? null, updatedAt: doc?.updatedAt ?? null };
}

export async function updateCityCards(content: CityCardsContent, actor: ActorSnapshot) {
  await CityCardsModel.findOneAndUpdate(
    { key: CITY_CARDS_KEY },
    { $set: { content, updatedBy: actor }, $setOnInsert: { key: CITY_CARDS_KEY } },
    { upsert: true }
  );
  return getCityCards();
}

// "Create missing pages": publishes a location page for every service the city
// has none for. Existing pages, drafts included, are left alone.
export async function createMissingCityPages(cityName: string, actor: ActorSnapshot) {
  const { cities } = await getPublicCityCards();
  const city = cities.find((c) => clean(c.name) === clean(cityName));
  if (!city) throw new NotFoundError('Save this city in City Cards first');

  const [services, { pages: statuses }] = await Promise.all([menuServices(), cityPages(cities)]);
  // The statuses are in the order of the services.
  const missing = services.filter((_, i) => !statuses[city.name][i]?.page);
  const created: string[] = [];
  const skipped: { serviceName: string; reason: string }[] = [];

  for (const service of missing) {
    const copy = copyFor(service.name);
    if (!copy) {
      skipped.push({ serviceName: service.name, reason: 'No ready-made text for this service. Use Add Location Page.' });
      continue;
    }
    const page = createLocationPageSchema.parse({
      pageType: 'SERVICE',
      navServiceId: service._id.toString(),
      location: city.name,
      slug: slugify(`${service.name} in ${city.name}`),
      ...buildCityPage(copy, { ...cityText(city.name), name: city.name }, cities.indexOf(city), service.path),
      status: 'PUBLISHED',
    });
    try {
      await createLocationPage(page, actor);
      created.push(service.name);
    } catch (error) {
      // e.g. the URL is already used by another page.
      if (!(error instanceof AppError)) throw error;
      skipped.push({ serviceName: service.name, reason: error.message });
    }
  }
  return { created, skipped, cityCards: await getCityCards() };
}
