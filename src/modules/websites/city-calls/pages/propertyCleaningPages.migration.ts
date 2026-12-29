import mongoose from 'mongoose';
import { NavbarServiceModel } from '../navbar/navbarService.model';
import PAGES from './propertyCleaningPages.json';
import { ServicePageModel } from './servicePage.model';
import { upsertServicePageSchema } from './servicePage.validation';

// Admin → Pages: Commercial, Restaurant and Villa Cleaning in the Page List,
// with the content the website shows for them today (nextfrontend
// configs/propertyCleaning.ts), so they are edited there like every other
// page. Runs once, after their navbar links exist (propertyCleaningLinks
// migration); a page deleted later in admin stays deleted.
const MIGRATION_ID = 'service-pages-property-cleaning';

export const PROPERTY_CLEANING_PAGES = PAGES.map((page) => upsertServicePageSchema.parse(page));

export async function addPropertyCleaningPages() {
  const migrations = mongoose.connection.db!.collection<{ _id: string; appliedAt: Date }>('appMigrations');
  if (await migrations.findOne({ _id: MIGRATION_ID })) return;

  const links = await NavbarServiceModel.find({ path: { $in: PROPERTY_CLEANING_PAGES.map((p) => `/services/${p.slug}`) } }).lean();
  // (no links yet: try again on the next start)
  if (!links.length) return;

  const added: string[] = [];
  for (const page of PROPERTY_CLEANING_PAGES) {
    const link = links.find((l) => l.path.toLowerCase() === `/services/${page.slug}`);
    if (!link) continue;
    const taken = await ServicePageModel.exists({ $or: [{ navServiceId: link._id }, { slug: page.slug }] });
    if (taken) continue;
    await ServicePageModel.create({ ...page, navServiceId: link._id, menuId: link.menuId });
    added.push(page.slug);
  }
  await migrations.updateOne({ _id: MIGRATION_ID }, { $setOnInsert: { appliedAt: new Date() } }, { upsert: true });
  if (added.length) console.log(`[pages] added ${added.join(', ')} to Admin → Pages`);
}
