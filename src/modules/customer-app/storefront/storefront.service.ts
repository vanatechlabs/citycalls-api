import mongoose from 'mongoose';
import { ConflictError, NotFoundError } from '../../../lib/errors';
import { IStorefrontTheme, StorefrontConfigModel, StorefrontThemeModel, STORE_THEME_COLOR_KEYS } from './storefront.model';
import type { SceneClip, ThemeGraphics } from './themeGraphics';
import { publicCategories } from './appCategories.service';
import { DEFAULT_CATEGORY_LAYOUT, tabsWithHeadline } from './homeText';
import { fullColors } from './themeBases';

type ThemeInput = Partial<Pick<IStorefrontTheme, 'key' | 'name' | 'base' | 'header' | 'colors' | 'eyebrow' | 'effects' | 'items' | 'graphics' | 'graphicsClip' | 'festive' | 'isDefault' | 'active' | 'priority'>> & {
  startsAt?: Date | null;
  endsAt?: Date | null;
};

// How far ahead the app is told about scheduled themes, so a theme starts on
// time even when the phone has not refreshed the storefront that day.
const LOOKAHEAD_MS = 45 * 86400000;
const DEFAULT_CHECKOUT = { onlinePayment: true, payAfterService: true };

async function loadConfig() {
  const existing = await StorefrontConfigModel.findOne({ key: 'default' });
  if (existing) return existing;
  try {
    return await StorefrontConfigModel.create({ key: 'default' });
  } catch (error) {
    // Two first requests raced; the other one created it.
    const created = await StorefrontConfigModel.findOne({ key: 'default' });
    if (created) return created;
    throw error;
  }
}

/** Which ways a fixed-price booking may be paid. */
export async function getCheckoutSettings() {
  const config = await StorefrontConfigModel.findOne({ key: 'default' }).select('checkout').lean();
  return { ...DEFAULT_CHECKOUT, ...(config?.checkout ?? {}) };
}

export async function getStorefrontConfig() {
  return loadConfig();
}

export async function updateStorefrontConfig(data: Record<string, unknown> & { version: number }, actorId?: string) {
  await loadConfig();
  const { version, ...changes } = data;
  // null = back to what the app shows by itself.
  const cleared = Object.keys(changes).filter((key) => changes[key] === null);
  const set = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== null && value !== undefined));
  const update: Record<string, unknown> = {
    $set: { ...set, ...(actorId ? { updatedBy: actorId } : {}) },
    $inc: { version: 1 },
    ...(cleared.length ? { $unset: Object.fromEntries(cleared.map((key) => [key, 1])) } : {}),
  };
  const saved = await StorefrontConfigModel.findOneAndUpdate({ key: 'default', version }, update, { new: true, runValidators: true });
  if (!saved) throw new ConflictError('Someone else changed the storefront. Reload to see their changes.', 'STALE_VERSION');
  return saved;
}

function themeStatus(theme: Pick<IStorefrontTheme, 'active' | 'startsAt' | 'endsAt' | 'isDefault'>, now = new Date()) {
  if (!theme.active) return 'inactive';
  if (theme.isDefault || !theme.startsAt || !theme.endsAt) return 'live';
  if (theme.endsAt <= now) return 'ended';
  return theme.startsAt <= now ? 'live' : 'scheduled';
}

function withStatus(theme: IStorefrontTheme) {
  return { ...theme.toObject(), status: themeStatus(theme) };
}

export async function listThemes(params: { status?: string }) {
  const themes = await StorefrontThemeModel.find().sort({ isDefault: -1, startsAt: 1, createdAt: 1 });
  const shaped = themes.map(withStatus);
  return !params.status || params.status === 'all' ? shaped : shaped.filter((theme) => theme.status === params.status);
}

export async function getTheme(id: string) {
  const theme = await StorefrontThemeModel.findById(id);
  if (!theme) throw new NotFoundError('Theme not found');
  return withStatus(theme);
}

function normalizeSchedule(input: ThemeInput) {
  const { startsAt, endsAt, ...rest } = input;
  const set: Record<string, unknown> = { ...rest };
  const unset: Record<string, 1> = {};
  if (startsAt === null) unset.startsAt = 1; else if (startsAt) set.startsAt = startsAt;
  if (endsAt === null) unset.endsAt = 1; else if (endsAt) set.endsAt = endsAt;
  return { set, unset };
}

/** Only one theme can be the everyday one; making a new default demotes the old. */
async function saveTheme(write: (session: mongoose.ClientSession) => Promise<IStorefrontTheme | null>, makeDefault: boolean, keepId?: string) {
  const session = await mongoose.startSession();
  let saved: IStorefrontTheme | null = null;
  try {
    await session.withTransaction(async () => {
      if (makeDefault) await StorefrontThemeModel.updateMany({ isDefault: true, ...(keepId ? { _id: { $ne: keepId } } : {}) }, { $set: { isDefault: false } }, { session });
      saved = await write(session);
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new ConflictError('A theme with this key already exists', 'DUPLICATE_THEME');
    throw error;
  } finally {
    await session.endSession();
  }
  return saved as IStorefrontTheme | null;
}

export async function createTheme(input: ThemeInput, actorId?: string) {
  const { set } = normalizeSchedule(input);
  const theme = await saveTheme(async (session) => {
    const [created] = await StorefrontThemeModel.create([{ ...set, createdBy: actorId, updatedBy: actorId }], { session });
    return created;
  }, Boolean(input.isDefault));
  return withStatus(theme!);
}

export async function updateTheme(id: string, input: ThemeInput, actorId?: string) {
  const current = await StorefrontThemeModel.findById(id);
  if (!current) throw new NotFoundError('Theme not found');
  const startsAt = input.startsAt === undefined ? current.startsAt : input.startsAt;
  const endsAt = input.endsAt === undefined ? current.endsAt : input.endsAt;
  const isDefault = input.isDefault ?? current.isDefault;
  if (Boolean(startsAt) !== Boolean(endsAt) || (startsAt && endsAt && endsAt <= startsAt)) throw new ConflictError('Pick both a start and an end, with the end after the start', 'INVALID_SCHEDULE');
  if (isDefault && startsAt) throw new ConflictError('The everyday theme runs all year, so it cannot have a schedule', 'DEFAULT_SCHEDULED');
  if (current.isDefault && input.isDefault === false) throw new ConflictError('Make another theme the everyday one first', 'DEFAULT_REQUIRED');
  if (current.isDefault && input.active === false) throw new ConflictError('The everyday theme cannot be switched off', 'DEFAULT_REQUIRED');
  const { set, unset } = normalizeSchedule(input);
  const theme = await saveTheme(
    (session) => StorefrontThemeModel.findByIdAndUpdate(id, { $set: { ...set, updatedBy: actorId }, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true, runValidators: true, session }),
    Boolean(input.isDefault) && !current.isDefault,
    id,
  );
  if (!theme) throw new NotFoundError('Theme not found');
  return withStatus(theme);
}

export async function deleteTheme(id: string) {
  const theme = await StorefrontThemeModel.findById(id);
  if (!theme) throw new NotFoundError('Theme not found');
  if (theme.isDefault) throw new ConflictError('Make another theme the everyday one before deleting this', 'DEFAULT_REQUIRED');
  await theme.deleteOne();
}

/** The 3D look as the apps read it: the clip, its place, and the photo colours. */
export function phoneGraphics(clip: SceneClip, graphics: ThemeGraphics) {
  return { image: clip.image, place: graphics.place, ...(clip.tint ? { tint: clip.tint } : {}) };
}

/** The JSON shape the customer app's StoreTheme.fromJson reads. */
function themeJson(theme: IStorefrontTheme) {
  const full = fullColors(theme.toObject());
  const colors = Object.fromEntries(STORE_THEME_COLOR_KEYS.flatMap((key) => (full.colors?.[key] ? [[key, full.colors[key]]] : [])));
  return {
    id: theme.key,
    name: theme.name,
    base: theme.base,
    ...(full.header?.length ? { header: full.header } : {}),
    ...colors,
    eyebrow: theme.eyebrow ?? null,
    effects: theme.effects ?? [],
    items: theme.items ?? [],
    ...(theme.graphics?.enabled && theme.graphicsClip ? { graphics: phoneGraphics(theme.graphicsClip, theme.graphics) } : {}),
    festive: theme.festive,
    ...(theme.startsAt ? { startsAt: theme.startsAt.toISOString() } : {}),
    ...(theme.endsAt ? { endsAt: theme.endsAt.toISOString() } : {}),
  };
}

/**
 * Everything the customer app needs to draw its storefront, in one cached
 * response: themes (the everyday one, brand looks and any scheduled for the
 * next few weeks), tabs/sections the admin changed, the headline, the live
 * category list, and checkout rules.
 * Festivals only come from here — the app's built-in calendar is switched off.
 */
export async function getPublicStorefront(now = new Date()) {
  const [config, categories, themes] = await Promise.all([
    StorefrontConfigModel.findOne({ key: 'default' }).lean(),
    publicCategories(),
    StorefrontThemeModel.find({ active: true, $or: [{ endsAt: { $exists: false } }, { endsAt: { $gt: now } }] }).sort({ priority: -1, startsAt: 1 }),
  ]);
  const horizon = new Date(now.getTime() + LOOKAHEAD_MS);
  const everyday = themes.find((theme) => theme.isDefault);
  const scheduled = themes.filter((theme) => !theme.isDefault && theme.startsAt && theme.endsAt && theme.startsAt < horizon);
  const unscheduled = themes.filter((theme) => !theme.startsAt);
  const tabs = tabsWithHeadline(config?.tabs ?? [], config?.homeText);
  return {
    version: config?.version ?? 1,
    updatedAt: (config?.updatedAt ?? null),
    defaultThemeId: everyday?.key ?? null,
    themes: unscheduled.map(themeJson),
    festivals: scheduled.map(themeJson),
    autoFestivals: false,
    ...(tabs.length ? { tabs } : {}),
    ...(config?.searchHints?.length ? { searchHints: config.searchHints } : {}),
    ...(config?.navBubble ? { navBubble: config.navBubble } : {}),
    autoCategoryTabs: config?.autoCategoryTabs ?? true,
    ...(config?.homeText ? { homeText: config.homeText } : {}),
    categories,
    categoryLayout: config?.categoryLayout ?? DEFAULT_CATEGORY_LAYOUT,
    allTabCategories: config?.allTabCategories ?? true,
    checkout: { ...DEFAULT_CHECKOUT, ...(config?.checkout ?? {}) },
    serverTime: now.toISOString(),
  };
}
