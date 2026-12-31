import { Types } from 'mongoose';
import { logActivity } from '../../../lib/auditLog';
import { NotFoundError } from '../../../lib/errors';
import { AccessTokenPayload } from '../../../lib/jwt';
import { ServiceModel } from '../../catalog/catalog.model';
import { MasterModel } from '../../config/master.model';
import { FileModel } from '../../files/files.model';
import { CATEGORY_LAYOUTS, SaveAppCategories } from './appCategories.validation';

// The category list of the customer app, straight from the SERVICE_CATEGORY
// masters: a category added or switched off in Masters follows by itself.

interface CategoryMeta { image?: string; icon?: string; appVisible?: boolean; appLayout?: string; appAction?: { type: string; value?: string } }

interface AppCategory {
  id: string;
  key: string;
  label: string;
  /** The uploaded picture; null = the app draws its own icon. */
  image: string | null;
  icon: string | null;
  order: number;
  visible: boolean;
  layout: (typeof CATEGORY_LAYOUTS)[number];
  /** null = open the category. */
  action: { type: string; value?: string } | null;
}

async function loadCategories(filter: { active?: boolean } = {}) {
  const masters = await MasterModel.find({ masterType: 'SERVICE_CATEGORY', ...filter }).sort({ sortOrder: 1, label: 1 }).lean();
  const ids = masters.map((master) => master._id);
  const [files, services] = await Promise.all([
    // The picture uploaded in Masters; the released apps read the newest one too.
    FileModel.find({ entityType: 'MASTER', entityId: { $in: ids }, category: 'CATALOG_IMAGE', deletedAt: { $exists: false } }).sort({ createdAt: 1 }).select('entityId url').lean(),
    ServiceModel.aggregate<{ _id: Types.ObjectId; count: number }>([{ $match: { active: true, categoryId: { $in: ids } } }, { $group: { _id: '$categoryId', count: { $sum: 1 } } }]),
  ]);
  const pictures = new Map(files.map((file) => [String(file.entityId), file.url]));
  const counts = new Map(services.map((row) => [String(row._id), row.count]));
  return masters.map((master, order) => {
    const id = String(master._id);
    const meta = (master.meta ?? {}) as CategoryMeta;
    const category: AppCategory = {
      id, key: master.key, label: master.label,
      image: pictures.get(id) ?? meta.image ?? null,
      icon: meta.icon || null,
      order,
      visible: meta.appVisible !== false,
      layout: meta.appLayout === 'wide' ? 'wide' : 'card',
      action: meta.appAction?.type && meta.appAction.type !== 'none' ? meta.appAction : null,
    };
    return { category, active: master.active, services: counts.get(id) ?? 0 };
  });
}

/** What customers see: switched-off, hidden and empty categories are left out. */
export async function publicCategories(): Promise<AppCategory[]> {
  return (await loadCategories({ active: true }))
    .filter((row) => row.category.visible && row.services > 0)
    .map((row, order) => ({ ...row.category, order }));
}

/** Every category for the editor, with the reason when customers don't see it. */
export async function listAppCategories() {
  return (await loadCategories()).map(({ category, active, services }) => ({
    ...category, active, services,
    notShown: !active ? 'SWITCHED_OFF' : !category.visible ? 'HIDDEN' : !services ? 'NO_SERVICES' : null,
  }));
}

/** Saves the order (as sent) and how each category looks, on the masters themselves. */
export async function saveAppCategories({ categories }: SaveAppCategories, actor: AccessTokenPayload) {
  const ids = categories.map((row) => row.id);
  const before = await MasterModel.find({ _id: { $in: ids }, masterType: 'SERVICE_CATEGORY' }).select('sortOrder meta').lean();
  if (before.length !== ids.length) throw new NotFoundError('A category was removed meanwhile. Reload the page.');
  // Some old masters have meta: null, which can't be written into.
  await MasterModel.updateMany({ _id: { $in: ids }, meta: null }, { $set: { meta: {} } });
  await MasterModel.bulkWrite(categories.map(({ id, visible, icon, layout, action }, sortOrder) => {
    const set: Record<string, unknown> = { sortOrder };
    const unset: Record<string, 1> = {};
    const put = (field: string, value: unknown) => {
      if (value === null || value === '') unset[field] = 1;
      else if (value !== undefined) set[field] = value;
    };
    put('meta.appVisible', visible);
    put('meta.icon', icon);
    put('meta.appLayout', layout);
    put('meta.appAction', action);
    return { updateOne: { filter: { _id: new Types.ObjectId(id), masterType: 'SERVICE_CATEGORY' as const }, update: { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) } } };
  }));
  await logActivity({
    entityType: 'APP_CATEGORIES', entityId: ids[0], user: actor, action: 'APP_CATEGORIES_SAVED', module: 'customer-app',
    oldValue: before.map((row) => ({ id: String(row._id), sortOrder: row.sortOrder, meta: row.meta })), newValue: categories,
  });
  return listAppCategories();
}
