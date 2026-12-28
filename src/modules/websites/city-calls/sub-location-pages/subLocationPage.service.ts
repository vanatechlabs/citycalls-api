import { Types } from 'mongoose';
import { ActorSnapshot } from '../../../../lib/actor';
import { ConflictError, NotFoundError, ValidationError } from '../../../../lib/errors';
import { cityName } from '../../../../scripts/locationSeo/cities';
import { cleanBlogHtml } from '../blogs/blogs.service';
import { LocationPageModel } from '../location-pages/locationPage.model';
import { unlinkMissingAreas } from './areaLinks';
import { SubLocationPageModel } from './subLocationPage.model';
import { CreateSubLocationPageInput, UpdateSubLocationPageInput } from './subLocationPage.validation';

// What admin shows of a sub location page's location page.
const PARENT_FIELDS = 'pageType title slug location serviceName status';

function assertId(id: string) {
  if (!Types.ObjectId.isValid(id)) throw new NotFoundError('Sub location page not found');
}

async function assertParent(parentId: string) {
  const parent = Types.ObjectId.isValid(parentId) ? await LocationPageModel.findById(parentId).select('_id').lean() : null;
  if (!parent) throw new ValidationError([{ field: 'parentId', code: 'NOT_FOUND', message: 'Please select the location page' }]);
}

async function assertSlugFree(parentId: string, slug: string, exceptId?: string) {
  const clash = await SubLocationPageModel.findOne({ parentId, slug, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select('_id').lean();
  if (clash) throw new ConflictError('Another sub location of this location page already uses this URL — please change it.', 'SLUG_TAKEN');
}

async function parentsById(ids: Types.ObjectId[]) {
  const parents = await LocationPageModel.find({ _id: { $in: ids } }).select(PARENT_FIELDS).lean();
  return new Map(parents.map((p) => [p._id.toString(), p]));
}

// ── Admin ──────────────────────────────────────────────────────────────────
// "Select Location Page": every location page, by city.
export function listParentOptions() {
  return LocationPageModel.find().sort({ location: 1, title: 1 }).select(PARENT_FIELDS).lean();
}

const LIST_FIELDS = 'parentId location slug title status createdAt updatedAt createdBy updatedBy';

// Thousands of pages, each with its full text: MongoDB runs out of memory
// sorting them ("Sort exceeded memory limit"), so only the fields needed are
// fetched and sorted here.
const oldestFirst = <T extends { createdAt: Date }>(pages: T[]) => pages.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

// Each with the location page it belongs to (`parent`, null if since deleted).
export async function listAdminSubLocationPages() {
  const pages = oldestFirst(await SubLocationPageModel.find().select(LIST_FIELDS).lean()).reverse();
  const parents = await parentsById(pages.map((p) => p.parentId));
  return pages.map((p) => ({ ...p, parent: parents.get(p.parentId.toString()) ?? null }));
}

export async function getAdminSubLocationPage(id: string) {
  assertId(id);
  const page = await SubLocationPageModel.findById(id).select('-__v').lean();
  if (!page) throw new NotFoundError('Sub location page not found');
  const parent = await LocationPageModel.findById(page.parentId).select(PARENT_FIELDS).lean();
  return { ...page, parent };
}

export async function createSubLocationPage(data: CreateSubLocationPageInput, actor: ActorSnapshot) {
  await assertParent(data.parentId);
  await assertSlugFree(data.parentId, data.slug);
  const created = await SubLocationPageModel.create({
    ...data,
    content: cleanBlogHtml(data.content),
    createdBy: actor,
    updatedBy: actor,
  });
  return created.toObject();
}

export async function updateSubLocationPage(id: string, data: UpdateSubLocationPageInput, actor: ActorSnapshot) {
  assertId(id);
  const existing = await SubLocationPageModel.findById(id).select('parentId slug').lean();
  if (!existing) throw new NotFoundError('Sub location page not found');
  if (data.parentId) await assertParent(data.parentId);
  if (data.parentId || data.slug) await assertSlugFree(data.parentId ?? existing.parentId.toString(), data.slug ?? existing.slug, id);

  const set: Record<string, unknown> = { ...data, updatedBy: actor };
  if (data.content !== undefined) set.content = cleanBlogHtml(data.content);
  const updated = await SubLocationPageModel.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true })
    .select('-__v')
    .lean();
  if (!updated) throw new NotFoundError('Sub location page not found');
  return updated;
}

export async function deleteSubLocationPage(id: string) {
  assertId(id);
  const deleted = await SubLocationPageModel.findByIdAndDelete(id);
  if (!deleted) throw new NotFoundError('Sub location page not found');
}

// ── Website ────────────────────────────────────────────────────────────────
const LINK_FIELDS = 'location slug title updatedAt';

// "Sector 18" before "Sector 120".
const BY_NAME = { locale: 'en', numericOrdering: true };

// A location page's published areas — its "Areas we serve" links.
export function listPublicSubLocations(parentId: Types.ObjectId) {
  return SubLocationPageModel.find({ parentId, status: 'PUBLISHED' }).sort({ location: 1 }).collation(BY_NAME).select(LINK_FIELDS).lean();
}

// Every published sub location page whose location page is published too: its
// website path, city and area (for the sitemap and llms.txt).
export async function listPublishedSubLocationPaths() {
  const parents = await LocationPageModel.find({ status: 'PUBLISHED' }).select('slug location').lean();
  const parentById = new Map(parents.map((p) => [p._id.toString(), p]));
  const pages = await SubLocationPageModel.find({ status: 'PUBLISHED', parentId: { $in: parents.map((p) => p._id) } })
    .select('parentId slug location createdAt updatedAt')
    .lean();
  return oldestFirst(pages).map((page) => {
    const parent = parentById.get(page.parentId.toString())!;
    return { path: `/${parent.slug}/${page.slug}`, city: cityName(parent.location), area: page.location, updatedAt: page.updatedAt };
  });
}

// citycalls.in/<parentSlug>/<slug>: the page, its location page (service,
// city, breadcrumb, fallback photo) and the location page's other areas.
export async function getPublicSubLocationPage(parentSlug: string, slug: string) {
  const parent = await LocationPageModel.findOne({ slug: parentSlug.toLowerCase(), status: 'PUBLISHED' })
    .select('pageType serviceName servicePath menuName location slug title heroImage heroImageAlt')
    .lean();
  if (!parent) throw new NotFoundError('Sub location page not found');
  const page = await SubLocationPageModel.findOne({ parentId: parent._id, slug: slug.toLowerCase(), status: 'PUBLISHED' })
    .select('-__v -createdBy -updatedBy -status')
    .lean();
  if (!page) throw new NotFoundError('Sub location page not found');
  const otherAreas = await SubLocationPageModel.find({ parentId: parent._id, status: 'PUBLISHED', _id: { $ne: page._id } })
    .sort({ location: 1 })
    .collation(BY_NAME)
    .select(LINK_FIELDS)
    .lean();
  const content = unlinkMissingAreas(page.content, parent.slug, otherAreas.map((a) => a.slug));
  return { ...page, content, parent, otherAreas, sameArea: await listSameArea(parent, page.location) };
}

const exactly = (text: string) => ({ $regex: `^${text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' });

// The same area's pages for the city's other services ("Refrigerator Service"
// from "AC Service in Indirapuram"), as website paths.
async function listSameArea(parent: { _id: Types.ObjectId; location: string }, area: string) {
  const siblings = await LocationPageModel.find({ status: 'PUBLISHED', location: exactly(parent.location), _id: { $ne: parent._id } })
    .select('slug serviceName servicePath')
    .lean();
  const byId = new Map(siblings.map((s) => [s._id.toString(), s]));
  const pages = await SubLocationPageModel.find({ parentId: { $in: siblings.map((s) => s._id) }, status: 'PUBLISHED', location: exactly(area) })
    .select('parentId slug title')
    .lean();
  return pages.map((p) => {
    const sibling = byId.get(p.parentId.toString())!;
    return { _id: p._id, title: p.title, serviceName: sibling.serviceName, servicePath: sibling.servicePath, path: `/${sibling.slug}/${p.slug}` };
  });
}
