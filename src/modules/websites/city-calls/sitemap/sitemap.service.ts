import { slugify } from '../../../../scripts/locationSeo/buildPage';
import { PageBackgroundModel } from '../backgrounds/pageBackground.model';
import { BlogModel } from '../blogs/blogs.model';
import { NavbarMenuModel } from '../navbar/navbarMenu.model';
import { NavbarServiceModel } from '../navbar/navbarService.model';
import { LocationPageModel } from '../location-pages/locationPage.model';
import { listPublishedSubLocationPaths } from '../sub-location-pages/subLocationPage.service';
import { ServicePageModel } from '../pages/servicePage.model';
import { SeoMetaModel } from '../seo/seoMeta.model';
import { STATIC_WEBSITE_PAGES } from '../seo/seoMeta.service';

export const WEBSITE_URL = 'https://citycalls.in';

export interface SitemapEntry {
  path: string;
  lastModified: Date;
  // The sitemap file it goes in, so Search Console reports each on its own:
  // "pages", "services", "blogs", "cities" or "areas-<city>".
  group: string;
}

// Every public page of the website: the fixed routes, each active service
// link under an active Navbar List menu, each published blog, location page
// and sub location page. The website turns this into /sitemap.xml, so a page
// added (or switched off) in admin shows up there without a redeploy.
export async function getSitemapEntries(): Promise<SitemapEntry[]> {
  const [menus, services, servicePages, seoMetas, backgrounds, blogs, locationPages, subLocations] = await Promise.all([
    NavbarMenuModel.find({ status: 'ACTIVE' }).sort({ sortOrder: 1, createdAt: 1 }).select('_id').lean(),
    NavbarServiceModel.find({ status: 'ACTIVE' }).sort({ sortOrder: 1, createdAt: 1 }).select('path menuId updatedAt').lean(),
    ServicePageModel.find({ status: 'ACTIVE' }).select('navServiceId updatedAt').lean(),
    SeoMetaModel.find({ status: 'ACTIVE' }).select('pagePath updatedAt').lean(),
    PageBackgroundModel.find({ status: 'ACTIVE' }).select('pagePath updatedAt').lean(),
    BlogModel.find({ status: 'PUBLISHED' }).sort({ publishedAt: -1 }).select('slug updatedAt').lean(),
    LocationPageModel.find({ status: 'PUBLISHED' }).sort({ createdAt: 1 }).select('slug updatedAt').lean(),
    listPublishedSubLocationPaths(),
  ]);

  // Menu by menu, in navbar order.
  const menuOrder = new Map(menus.map((m, index) => [m._id.toString(), index]));
  const liveServices = services
    .filter((s) => menuOrder.has(s.menuId.toString()))
    .sort((a, b) => menuOrder.get(a.menuId.toString())! - menuOrder.get(b.menuId.toString())!);
  const pageUpdatedAt = new Map(servicePages.map((p) => [p.navServiceId.toString(), p.updatedAt]));

  const entries = new Map<string, SitemapEntry>();
  // A page counts as changed when its link, content, SEO or background was.
  const touch = (path: string, date?: Date) => {
    const entry = entries.get(path.toLowerCase());
    if (entry && date && date > entry.lastModified) entry.lastModified = date;
  };
  const add = (group: string, path: string, date?: Date) => {
    const key = path.toLowerCase();
    // Fixed routes with no admin edits yet still need a date.
    if (!entries.has(key)) entries.set(key, { path: key, lastModified: new Date('2026-01-01T00:00:00.000Z'), group });
    touch(key, date);
  };

  for (const page of STATIC_WEBSITE_PAGES) add('pages', page.path);
  for (const service of liveServices) {
    add('services', service.path, service.updatedAt);
    touch(service.path, pageUpdatedAt.get(service._id.toString()));
  }
  for (const blog of blogs) {
    add('blogs', `/blogs/${blog.slug}`, blog.updatedAt);
    touch('/blogs', blog.updatedAt);
  }
  for (const page of locationPages) add('cities', `/${page.slug}`, page.updatedAt);
  for (const page of subLocations) add(`areas-${slugify(page.city)}`, page.path, page.updatedAt);
  for (const meta of seoMetas) touch(meta.pagePath, meta.updatedAt);
  for (const background of backgrounds) touch(background.pagePath, background.updatedAt);

  return [...entries.values()];
}
