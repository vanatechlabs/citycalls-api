// Seeds Admin → Blog Section → Sub Location Page List with a page for each
// Ghaziabad, Noida (with Greater Noida), Delhi, Gurugram and Faridabad locality
// under every service's location page of its city (Home Appliance, Home
// Cleaning, Pest Control), e.g. citycalls.in/ac-service-in-noida/sector-62. The location pages themselves
// must exist first: run seed:location-pages before this.
//
// Safe to re-run: an area that already has a page is never duplicated, and a
// page edited in admin is never touched. Only pages this script made, and
// nobody has edited since, are refreshed when the copy here changes.
//
// It lives in src/ (not scripts/) so it is part of the live server's build:
//   Local:  npm run seed:sub-location-pages
//   Live:   npm run seed:sub-location-pages:live      (in the server's terminal)
// Options (after "--"):
//   --dry-run        show what would happen, change nothing
//   --draft          create the pages as drafts
//   --menu=cleaning  only the services of this menu (appliance, cleaning, pest)
//   --service=ac     only the services whose name has this word
//   --city=noida     only this city
//   --area=dwarka    only the areas whose name has this word
//   --priority=high  only the areas marked with this priority

import { resolveActor } from '../lib/actor';
import { connectDb, disconnectDb } from '../lib/db';
import { cleanBlogHtml } from '../modules/websites/city-calls/blogs/blogs.service';
import { LocationPageModel } from '../modules/websites/city-calls/location-pages/locationPage.model';
import { SubLocationPageModel } from '../modules/websites/city-calls/sub-location-pages/subLocationPage.model';
import { createSubLocationPage, updateSubLocationPage } from '../modules/websites/city-calls/sub-location-pages/subLocationPage.service';
import { createSubLocationPageSchema } from '../modules/websites/city-calls/sub-location-pages/subLocationPage.validation';
import { buildAreaPage, slugify } from './locationSeo/buildPage';
import type { Area } from './locationSeo/areas';
import { DELHI_AREAS } from './locationSeo/delhiAreas';
import { FARIDABAD_AREAS } from './locationSeo/faridabadAreas';
import { GHAZIABAD_AREAS } from './locationSeo/ghaziabadAreas';
import { GURUGRAM_AREAS } from './locationSeo/gurugramAreas';
import { NOIDA_AREAS } from './locationSeo/noidaAreas';
import { CITIES } from './locationSeo/cities';
import { changedFields, hasWords, isUntouched, seedOptions } from './locationSeo/seedPage';
import { copyFor } from './locationSeo/services';

const TAG = '[seed:sub-location-pages]';
const AREAS: Record<string, Area[]> = {
  Ghaziabad: GHAZIABAD_AREAS,
  Noida: NOIDA_AREAS,
  'Delhi NCR': DELHI_AREAS,
  Gurugram: GURUGRAM_AREAS,
  Faridabad: FARIDABAD_AREAS,
};
const PARALLEL = 6;

const { dryRun, status, option } = seedOptions();
const menuFilter = option('menu');
const serviceFilter = option('service');
const cityFilter = option('city');
const priorityFilter = option('priority');
const areaFilter = option('area');

type Count = { added: number; refreshed: number; kept: number };

async function seedCity({ name: city, match, alsoCalled }: (typeof CITIES)[number], actor: Awaited<ReturnType<typeof resolveActor>>, total: Count) {
  const areas = AREAS[city] ?? [];
  const found = await LocationPageModel.find({ status: 'PUBLISHED', pageType: 'SERVICE', location: match })
    .select('slug title menuName serviceName servicePath location')
    .sort({ serviceName: 1 })
    .lean();
  // One page per service: a second one ("Delhi" beside "Delhi NCR") would get
  // copies of the same areas. The one with the city's exact name comes first.
  const exact = (p: { location: string }) => Number(p.location.trim().toLowerCase() === city.toLowerCase());
  const parents = [...found].sort((a, b) => exact(b) - exact(a)).filter((p, i, all) => all.findIndex((other) => other.servicePath === p.servicePath) === i);
  const chosen = parents.filter((p) => hasWords(p.menuName, menuFilter) && hasWords(p.serviceName, serviceFilter));
  if (chosen.length === 0) {
    console.log(`${TAG} skip ${city}: no published location page${menuFilter || serviceFilter ? ` matching "${[menuFilter, serviceFilter].filter(Boolean).join(' / ')}"` : ''}`);
    return;
  }

  for (const parent of chosen) {
    const copy = copyFor(parent.serviceName);
    if (!copy) {
      console.log(`${TAG} skip /${parent.slug}: no copy written for "${parent.serviceName}"`);
      continue;
    }
    const saved = await SubLocationPageModel.find({ parentId: parent._id }).lean();
    const count: Count = { added: 0, refreshed: 0, kept: 0 };
    // An area added in admin may have its own URL (e.g. "ac-repair-in-kavi-nagar").
    const savedFor = (name: string) => saved.find((p) => p.slug === slugify(name) || p.location.trim().toLowerCase() === name.toLowerCase());
    const isChosen = (area: Area) => (!priorityFilter || area.priority === priorityFilter) && hasWords(area.name, areaFilter);
    // Neighbours that have, or are about to get, a page.
    const slugOf = (name: string) => savedFor(name)?.slug ?? (areas.some((a) => a.name === name && isChosen(a)) ? slugify(name) : null);

    const seedArea = async (index: number) => {
      const area = areas[index];
      if (!isChosen(area)) return;
      const text = buildAreaPage(copy, area, index, city, parent, slugOf, alsoCalled);
      const existing = savedFor(area.name);
      if (!existing) {
        const page = createSubLocationPageSchema.parse({ parentId: parent._id.toString(), location: area.name, slug: slugify(area.name), ...text, status });
        if (!dryRun) await createSubLocationPage(page, actor);
        count.added += 1;
        return;
      }
      const changes = isUntouched(existing) ? changedFields(existing, { ...text, content: cleanBlogHtml(text.content) }) : {};
      if (Object.keys(changes).length === 0) {
        count.kept += 1;
        return;
      }
      if (!dryRun) await updateSubLocationPage(existing._id.toString(), changes, actor);
      count.refreshed += 1;
    };

    for (let i = 0; i < areas.length; i += PARALLEL) {
      await Promise.all(areas.slice(i, i + PARALLEL).map((_, offset) => seedArea(i + offset)));
    }
    console.log(`${TAG} /${parent.slug}: ${count.added} added, ${count.refreshed} refreshed, ${count.kept} left as they are`);
    total.added += count.added;
    total.refreshed += count.refreshed;
    total.kept += count.kept;
  }
}

async function main() {
  await connectDb();
  const cities = CITIES.filter((c) => !cityFilter || c.match.test(cityFilter));
  if (cities.length === 0) throw new Error(`No areas for "${cityFilter}". Cities: ${CITIES.map((c) => c.name).join(', ')}`);
  const actor = await resolveActor();
  const total: Count = { added: 0, refreshed: 0, kept: 0 };
  for (const city of cities) await seedCity(city, actor, total);
  console.log(`${TAG} ${dryRun ? 'DRY RUN, nothing saved' : 'done'}: ${total.added} added, ${total.refreshed} refreshed, ${total.kept} left as they are`);
}

main()
  .catch((error) => {
    console.error(`${TAG} failed`, error);
    process.exitCode = 1;
  })
  .finally(() => disconnectDb());
