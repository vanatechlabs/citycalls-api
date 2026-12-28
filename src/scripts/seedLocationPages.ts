// Seeds Admin → Blog Section → Location Page List with a city page for every
// service of the Navbar List (Home Appliance, Home Cleaning, Pest Control), in
// each city of locationSeo/cities.ts (e.g. citycalls.in/ac-service-in-noida),
// and Admin → City Cards with their cards, unless it has been saved before.
//
// Safe to run on the live site, and to re-run. A city that already has a page
// for a service keeps it, whatever its URL and however the city is spelt
// ("Delhi", "Gaziabad"), so no second page is made for the same search. A page
// edited in admin is never touched; one this script made, and nobody has
// edited since, is refreshed when the copy changes.
//
//   Local:  npm run seed:location-pages
//   Live:   npm run seed:location-pages:live      (in the server's terminal)
// Run it before seed:sub-location-pages. Options (after "--"):
//   --dry-run         show what would happen, change nothing
//   --draft           create the pages as drafts
//   --menu=cleaning   only the services of this menu (appliance, cleaning, pest)
//   --service=ac      only the services whose name has this word
//   --city=gurugram   only this city

import { resolveActor } from '../lib/actor';
import { connectDb, disconnectDb } from '../lib/db';
import { cleanBlogHtml } from '../modules/websites/city-calls/blogs/blogs.service';
import { cityCardsDefault } from '../modules/websites/city-calls/city-cards/cityCards.defaults';
import { getCityCards, updateCityCards } from '../modules/websites/city-calls/city-cards/cityCards.service';
import { LocationPageModel } from '../modules/websites/city-calls/location-pages/locationPage.model';
import { createLocationPage, updateLocationPage } from '../modules/websites/city-calls/location-pages/locationPage.service';
import { createLocationPageSchema } from '../modules/websites/city-calls/location-pages/locationPage.validation';
import { NavbarMenuModel } from '../modules/websites/city-calls/navbar/navbarMenu.model';
import { NavbarServiceModel } from '../modules/websites/city-calls/navbar/navbarService.model';
import { buildCityPage, slugify } from './locationSeo/buildPage';
import { CITIES } from './locationSeo/cities';
import { changedFields, hasWords, isUntouched, seedOptions } from './locationSeo/seedPage';
import { copyFor } from './locationSeo/services';

const TAG = '[seed:location-pages]';
const { dryRun, status, option } = seedOptions();
const menuFilter = option('menu');
const serviceFilter = option('service');
const cityFilter = option('city');

const cleanPath = (path: string) => path.replace(/\/+$/, '').toLowerCase();

async function main() {
  await connectDb();
  const chosen = CITIES.filter((city) => !cityFilter || city.match.test(cityFilter));
  if (chosen.length === 0) throw new Error(`No city "${cityFilter}". Cities: ${CITIES.map((c) => c.name).join(', ')}`);
  const allMenus = await NavbarMenuModel.find({ status: 'ACTIVE' }).sort({ sortOrder: 1 }).lean();
  const menus = allMenus.filter((menu) => hasWords(menu.name, menuFilter));
  if (menus.length === 0) throw new Error(`Navbar List has no ${menuFilter ? `"${menuFilter}" ` : ''}menu. Menus: ${allMenus.map((m) => m.name).join(', ') || 'none, run "npm run seed:navbar" first'}`);
  const byMenu = await Promise.all(menus.map((menu) => NavbarServiceModel.find({ menuId: menu._id, status: 'ACTIVE' }).sort({ sortOrder: 1 }).lean()));
  const services = byMenu.flat();
  const saved = await LocationPageModel.find({ pageType: 'SERVICE' }).lean();
  const usedSlugs = new Set((await LocationPageModel.find().select('slug').lean()).map((p) => p.slug));
  const actor = await resolveActor();
  const count = { added: 0, refreshed: 0, kept: 0 };

  for (const service of services.filter((s) => hasWords(s.name, serviceFilter))) {
    const copy = copyFor(service.name);
    if (!copy) {
      console.log(`${TAG} skip "${service.name}": no copy written for it`);
      continue;
    }
    for (const city of chosen) {
      const text = buildCityPage(copy, city, CITIES.indexOf(city), service.path);
      const existing = saved.filter((p) => cleanPath(p.servicePath) === cleanPath(service.path) && city.match.test(p.location));
      if (existing.length === 0) {
        const slug = slugify(`${service.name} in ${city.name}`);
        if (usedSlugs.has(slug)) {
          console.log(`${TAG} skip /${slug}: another page already uses this URL`);
          continue;
        }
        const page = createLocationPageSchema.parse({ pageType: 'SERVICE', navServiceId: service._id.toString(), location: city.name, slug, ...text, status });
        if (!dryRun) await createLocationPage(page, actor);
        console.log(`${TAG} add /${slug}`);
        count.added += 1;
        continue;
      }
      for (const page of existing) {
        const changes = isUntouched(page) ? changedFields(page, { ...text, content: cleanBlogHtml(text.content) }) : {};
        if (Object.keys(changes).length === 0) {
          count.kept += 1;
          continue;
        }
        if (!dryRun) await updateLocationPage(page._id.toString(), changes, actor);
        count.refreshed += 1;
      }
    }
  }

  const cards = await getCityCards();
  if (cards.unlisted.length > 0) console.log(`${TAG} no city card for: ${cards.unlisted.join(', ')} (new, or a spelling to correct in Location Page List)`);
  if (cards.saved) {
    console.log(`${TAG} City Cards already saved: left as they are`);
  } else {
    if (!dryRun) await updateCityCards(cityCardsDefault(), actor);
    console.log(`${TAG} City Cards ${dryRun ? 'would be saved' : 'saved'}`);
  }
  console.log(`${TAG} ${dryRun ? 'DRY RUN, nothing saved' : 'done'}: ${count.added} added, ${count.refreshed} refreshed, ${count.kept} left as they are`);
}

main()
  .catch((error) => {
    console.error(`${TAG} failed`, error);
    process.exitCode = 1;
  })
  .finally(() => disconnectDb());
