import { Types } from 'mongoose';
import { logActivity } from '../../lib/auditLog';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import type { AccessTokenPayload } from '../../lib/jwt';
import { VendorAppConfigModel } from '../vendor-app/vendorApp.model';
import { AppTip, AppTipModel, TipSettings, TipSettingsModel, TipThemeModel } from './appContent.model';
import type { TipInput, TipSettingsInput } from './appContent.validation';
import { assertOwnImages } from './ownImages';
import { DEFAULT_TIP_STYLE, TipStyle } from './tipStyle';

const MODULE = 'marketing';
/** Far more than a home page can use; keeps the phones' answer small. */
const MAX_TIPS = 60;

// ─── Settings ───────────────────────────────────────────────────────────────

type PlainTipSettings = Pick<TipSettings, 'mode' | 'order' | 'title' | 'autoplay'>;
export const DEFAULT_TIP_SETTINGS: PlainTipSettings = { mode: 'FEATURED', order: 'FEATURED_FIRST', title: 'Tips for you', autoplay: true };

export async function getTipSettings(): Promise<PlainTipSettings> {
  const saved = await TipSettingsModel.findOne({ key: 'default' }).lean();
  if (!saved) return { ...DEFAULT_TIP_SETTINGS };
  return { mode: saved.mode, order: saved.order, title: saved.title, autoplay: saved.autoplay };
}

export async function saveTipSettings(input: TipSettingsInput, actor: AccessTokenPayload) {
  const before = await getTipSettings();
  const saved = await TipSettingsModel.findOneAndUpdate({ key: 'default' }, { $set: { ...input, updatedBy: actor.sub } }, { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true });
  await logActivity({ entityType: 'APP_TIP_SETTINGS', entityId: String(saved._id), user: actor, action: 'APP_TIP_SETTINGS_UPDATED', module: MODULE, oldValue: before, newValue: input });
  return getTipSettings();
}

// ─── Finished looks ─────────────────────────────────────────────────────────

interface Look { themeId?: Types.ObjectId | null; style?: TipStyle | null }
const plainStyle = ({ from, to, text, accent, pattern, finish }: TipStyle): TipStyle => ({ from, to, text, accent, pattern, finish });

/**
 * The finished colours of each card, in the same order: its theme as it is
 * now, or its own colours. null = the card has neither.
 */
export async function finishedStyles(cards: Look[]): Promise<(TipStyle | null)[]> {
  const ids = cards.flatMap((card) => (card.themeId ? [card.themeId] : []));
  const themes = ids.length ? await TipThemeModel.find({ _id: { $in: ids } }).select('style').lean() : [];
  const byId = new Map(themes.map((theme) => [String(theme._id), theme.style]));
  return cards.map((card) => {
    const style = (card.themeId && byId.get(String(card.themeId))) || card.style;
    return style ? plainStyle(style) : null;
  });
}

export async function assertThemesExist(ids: (string | null | undefined)[], field: string): Promise<void> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!wanted.length || (await TipThemeModel.countDocuments({ _id: { $in: wanted } })) === wanted.length) return;
  throw new ValidationError([{ field, code: 'NOT_FOUND', message: 'This theme no longer exists. Pick another one.' }]);
}

// ─── Tips ───────────────────────────────────────────────────────────────────

type TipState = 'LIVE' | 'OFF' | 'SCHEDULED' | 'ENDED';
function stateOf(tip: Pick<AppTip, 'active' | 'startsAt' | 'endsAt'>, now: Date): TipState {
  if (!tip.active) return 'OFF';
  if (tip.endsAt && tip.endsAt <= now) return 'ENDED';
  return tip.startsAt && tip.startsAt > now ? 'SCHEDULED' : 'LIVE';
}

const IN_ORDER = { order: 1, createdAt: 1, _id: 1 } as const;

/** For the CRM: every tip with its state and the look customers get. */
async function forOffice(tips: AppTip[]) {
  const now = new Date();
  const styles = await finishedStyles(tips);
  return tips.map((tip, i) => ({ ...tip, state: stateOf(tip, now), finishedStyle: styles[i] ?? DEFAULT_TIP_STYLE }));
}

export const listTips = async () => forOffice(await AppTipModel.find().sort(IN_ORDER).lean());

function assertDates(startsAt?: Date | null, endsAt?: Date | null) {
  if (startsAt && endsAt && endsAt <= startsAt) throw new ValidationError([{ field: 'endsAt', code: 'INVALID', message: 'The end must be after the start' }]);
}

/** Choosing a theme drops the card's own colours, and the other way round. */
function withOneLook(input: TipInput): TipInput {
  if (input.themeId) return { ...input, style: null };
  return input.style ? { ...input, themeId: null } : input;
}

export async function createTip(input: TipInput, actor: AccessTokenPayload, hosts: string[]) {
  assertDates(input.startsAt, input.endsAt);
  await Promise.all([assertThemesExist([input.themeId], 'themeId'), assertOwnImages([{ field: 'image', value: input.image }], hosts)]);
  if ((await AppTipModel.countDocuments()) >= MAX_TIPS) throw new ConflictError(`There are already ${MAX_TIPS} tips. Change one you no longer need.`, 'TOO_MANY_TIPS');
  const last = await AppTipModel.findOne().sort({ order: -1 }).select('order').lean();
  const tip = await AppTipModel.create({ ...withOneLook(input), order: (last?.order ?? -1) + 1, updatedBy: actor.sub });
  await logActivity({ entityType: 'APP_TIP', entityId: tip.id, user: actor, action: 'APP_TIP_CREATED', module: MODULE, newValue: input });
  return (await forOffice([tip.toObject()]))[0];
}

export async function updateTip(id: string, input: TipInput, actor: AccessTokenPayload, hosts: string[]) {
  const before = await AppTipModel.findById(id).lean();
  if (!before) throw new NotFoundError('This tip no longer exists');
  assertDates(input.startsAt === undefined ? before.startsAt : input.startsAt, input.endsAt === undefined ? before.endsAt : input.endsAt);
  await Promise.all([assertThemesExist([input.themeId], 'themeId'), assertOwnImages([{ field: 'image', value: input.image }], hosts, [before.image])]);
  const tip = await AppTipModel.findByIdAndUpdate(id, { $set: { ...withOneLook(input), updatedBy: actor.sub } }, { new: true, runValidators: true }).lean();
  if (!tip) throw new NotFoundError('This tip no longer exists');
  const oldValue = Object.fromEntries(Object.keys(input).map((key) => [key, before[key as keyof AppTip]]));
  await logActivity({ entityType: 'APP_TIP', entityId: id, user: actor, action: 'APP_TIP_UPDATED', module: MODULE, oldValue, newValue: input });
  return (await forOffice([tip]))[0];
}

export async function deleteTip(id: string, actor: AccessTokenPayload) {
  const tip = await AppTipModel.findByIdAndDelete(id).lean();
  if (!tip) throw new NotFoundError('This tip no longer exists');
  await logActivity({ entityType: 'APP_TIP', entityId: id, user: actor, action: 'APP_TIP_DELETED', module: MODULE, oldValue: tip });
}

/** Tips a colleague added meanwhile keep their place after the listed ones. */
export async function reorderTips(ids: string[], actor: AccessTokenPayload) {
  const current = (await AppTipModel.find().sort(IN_ORDER).select('_id').lean()).map((tip) => String(tip._id));
  if (ids.some((id) => !current.includes(id))) throw new ConflictError('The list has changed. Reload it and try again.', 'STALE_LIST');
  const next = [...ids, ...current.filter((id) => !ids.includes(id))];
  await AppTipModel.bulkWrite(next.map((id, order) => ({ updateOne: { filter: { _id: new Types.ObjectId(id) }, update: { $set: { order } } } })));
  await logActivity({ entityType: 'APP_TIP', entityId: next[0], user: actor, action: 'APP_TIPS_REORDERED', module: MODULE, oldValue: current, newValue: next });
  return listTips();
}

/** What phones get: only tips that are on right now, in order, with finished looks. */
export async function publicTips(now = new Date()) {
  const settings = await getTipSettings();
  // Featured only: the app doesn't show tips, so it doesn't have to load them.
  if (settings.mode === 'FEATURED') return { tipSettings: settings, tips: [] };
  const tips = await AppTipModel.find({
    active: true,
    $and: [{ $or: [{ startsAt: null }, { startsAt: { $lte: now } }] }, { $or: [{ endsAt: null }, { endsAt: { $gt: now } }] }],
  }).sort(IN_ORDER).lean();
  const styles = await finishedStyles(tips);
  return {
    tipSettings: settings,
    tips: tips.map((tip, i) => ({
      id: String(tip._id), tag: tip.tag, title: tip.title, body: tip.body, image: tip.image ?? null, imagePosition: tip.imagePosition, layout: tip.layout,
      style: styles[i] ?? DEFAULT_TIP_STYLE,
      button: tip.button ? { text: tip.button.text, action: { type: tip.button.action.type, ...(tip.button.action.value ? { value: tip.button.action.value } : {}) } } : null,
      tabs: tip.tabs,
    })),
  };
}

// ─── Themes ─────────────────────────────────────────────────────────────────

/** How many cards of each app wear a theme. */
async function themeUse(id: string) {
  const [tips, config] = await Promise.all([AppTipModel.countDocuments({ themeId: id }), VendorAppConfigModel.findOne({ 'banners.themeId': id }).select('banners.themeId').lean()]);
  return tips + (config?.banners.filter((banner) => String(banner.themeId) === id).length ?? 0);
}

export async function listTipThemes() {
  const themes = await TipThemeModel.find().sort({ createdAt: 1, _id: 1 }).lean();
  const [tips, config] = await Promise.all([AppTipModel.find({ themeId: { $ne: null } }).select('themeId').lean(), VendorAppConfigModel.findOne({ key: 'default' }).select('banners.themeId').lean()]);
  const used = new Map<string, number>();
  for (const { themeId } of [...tips, ...(config?.banners ?? [])]) if (themeId) used.set(String(themeId), (used.get(String(themeId)) ?? 0) + 1);
  return themes.map((theme) => ({ ...theme, usedBy: used.get(String(theme._id)) ?? 0 }));
}

async function sameNameRefused<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new ConflictError('A theme with this name already exists', 'DUPLICATE_THEME');
    throw error;
  }
}

export async function createTipTheme(input: { name: string; style: TipStyle }, actor: AccessTokenPayload) {
  const theme = await sameNameRefused(() => TipThemeModel.create({ ...input, updatedBy: actor.sub }));
  await logActivity({ entityType: 'APP_TIP_THEME', entityId: theme.id, user: actor, action: 'APP_TIP_THEME_CREATED', module: MODULE, newValue: input });
  return { ...theme.toObject(), usedBy: 0 };
}

export async function updateTipTheme(id: string, input: { name?: string; style?: TipStyle }, actor: AccessTokenPayload) {
  const before = await TipThemeModel.findById(id).lean();
  if (!before) throw new NotFoundError('This theme no longer exists');
  const theme = await sameNameRefused(() => TipThemeModel.findByIdAndUpdate(id, { $set: { ...input, updatedBy: actor.sub } }, { new: true, runValidators: true }).lean());
  if (!theme) throw new NotFoundError('This theme no longer exists');
  await logActivity({ entityType: 'APP_TIP_THEME', entityId: id, user: actor, action: 'APP_TIP_THEME_UPDATED', module: MODULE, oldValue: { name: before.name, style: before.style }, newValue: input });
  return { ...theme, usedBy: await themeUse(id) };
}

export async function deleteTipTheme(id: string, actor: AccessTokenPayload) {
  const theme = await TipThemeModel.findById(id).lean();
  if (!theme) throw new NotFoundError('This theme no longer exists');
  const used = await themeUse(id);
  if (used) throw new ConflictError(`${used === 1 ? 'One card uses' : `${used} cards use`} this theme. Give ${used === 1 ? 'it' : 'them'} another theme first.`, 'THEME_IN_USE');
  await TipThemeModel.deleteOne({ _id: id });
  await logActivity({ entityType: 'APP_TIP_THEME', entityId: id, user: actor, action: 'APP_TIP_THEME_DELETED', module: MODULE, oldValue: { name: theme.name, style: theme.style } });
}
