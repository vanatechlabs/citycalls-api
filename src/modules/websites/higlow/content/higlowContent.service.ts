import { ActorSnapshot } from '../../../../lib/actor';
import { NotFoundError, ValidationError } from '../../../../lib/errors';
import DEFAULTS from './higlowContent.defaults.json';
import { HiGlowContentSectionModel } from './higlowContent.model';
import { sectionSchema } from './higlowContent.schema';
import { HIGLOW_SECTIONS, HIGLOW_SECTION_KEYS, sectionSpec } from './higlowContent.spec';

type Content = Record<string, unknown>;
type SectionDoc = { _id: unknown; key: string; content: Content; updatedBy?: ActorSnapshot; updatedAt?: Date };

const DEFAULT_CONTENT = DEFAULTS as Record<string, Content>;
export const higlowDefault = (key: string): Content => structuredClone(DEFAULT_CONTENT[key] ?? {});

// A saved section with any field added since it was saved filled from the defaults.
const withDefaults = (key: string, saved: Content): Content => ({ ...higlowDefault(key), ...saved });

function specOrThrow(key: string) {
  const spec = sectionSpec(key);
  if (!spec) throw new NotFoundError('Section not found');
  return spec;
}

// Admin → Website Section → HiGlow: every section, for the menu and its forms.
export const listHiGlowSections = () => HIGLOW_SECTIONS.map(({ key, label, group, description }) => ({ key, label, group, description }));

// A section with its form spec. Created with the website's current content on
// first open, so the form is never empty. Reading must not touch a saved
// document (the form resets when updatedAt changes).
export async function getHiGlowSection(key: string) {
  const spec = specOrThrow(key);
  const existing = await HiGlowContentSectionModel.findOne({ key }).lean<SectionDoc>();
  const doc = existing ?? await HiGlowContentSectionModel.findOneAndUpdate(
    { key },
    { $setOnInsert: { key, content: higlowDefault(key) } },
    { new: true, upsert: true }
  ).lean<SectionDoc>();
  // id: the section's own record — images uploaded in its form are filed under it.
  return { id: String(doc!._id), key, spec, content: withDefaults(key, doc!.content), updatedBy: doc!.updatedBy, updatedAt: doc!.updatedAt };
}

export async function updateHiGlowSection(key: string, body: unknown, actor: ActorSnapshot) {
  const spec = specOrThrow(key);
  const parsed = sectionSchema(spec).safeParse(body);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'general',
      code: 'INVALID',
      message: issue.message,
    })));
  }
  await HiGlowContentSectionModel.updateOne(
    { key },
    { $set: { content: parsed.data, updatedBy: actor }, $setOnInsert: { key } },
    { upsert: true }
  );
  cache = null;
  return getHiGlowSection(key);
}

// Everything the website needs, in one call: saved sections, and the default
// content for any never saved. Cached briefly — bookings read the catalog too.
let cache: { at: number; content: Record<string, Content> } | null = null;
const CACHE_MS = 30_000;

export async function getHiGlowContent(): Promise<Record<string, Content>> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.content;
  const docs = await HiGlowContentSectionModel.find({ key: { $in: HIGLOW_SECTION_KEYS } }).select('key content').lean<SectionDoc[]>();
  const saved = new Map(docs.map((d) => [d.key, d.content]));
  const content = Object.fromEntries(HIGLOW_SECTION_KEYS.map((key) => {
    const value = saved.get(key);
    return [key, value ? withDefaults(key, value) : higlowDefault(key)];
  }));
  cache = { at: Date.now(), content };
  return content;
}

export function clearHiGlowContentCache() {
  cache = null;
}

// ─── Catalog & locations, as bookings use them ─────────────────────────────

export interface CatalogService {
  slug: string;
  name: string;
  price: number;
  duration: number;
  description: string;
  popular: boolean;
  atHome: boolean;
  active: boolean;
}

export interface CatalogCategory {
  slug: string;
  title: string;
  active: boolean;
  services: CatalogService[];
}

export async function getHiGlowCatalog() {
  const content = await getHiGlowContent();
  return ((content.catalog as { categories?: CatalogCategory[] })?.categories ?? []);
}

// An active service of an active category, with that category.
export async function findHiGlowService(slug: string) {
  for (const category of await getHiGlowCatalog()) {
    if (!category.active) continue;
    const service = category.services.find((s) => s.slug === slug && s.active);
    if (service) return { service, category };
  }
  return null;
}

// Cities customers can book a home visit in (Location Pages).
export async function getHiGlowCities() {
  const content = await getHiGlowContent();
  const cities = (content.locations as { cities?: { name: string; active: boolean }[] })?.cities ?? [];
  return cities.filter((c) => c.active).map((c) => c.name);
}
