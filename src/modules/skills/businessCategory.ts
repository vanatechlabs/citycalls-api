import { Types } from 'mongoose';
import { MasterModel } from '../config/master.model';
import { ServiceModel } from '../catalog/catalog.model';

// The lines of business a service belongs to and a partner is approved for.
// They live as BUSINESS_CATEGORY masters; a SERVICE_CATEGORY master points at
// one through meta.businessCategory.
export const DEFAULT_BUSINESS_CATEGORIES = [
  { key: 'HIGLOW', label: 'HiGlow (Beauty & Salon)', description: 'Salon, make-up, spa and grooming at home' },
  { key: 'CLAPPRO', label: 'ClapPro (Home Help)', description: 'House help by the hour: cooking, dishes, laundry, dusting' },
  { key: 'HOME_APPLIANCES', label: 'Home Appliances', description: 'AC, fridge, washing machine, RO, geyser and other appliances' },
  { key: 'PEST_CONTROL', label: 'Pest Control', description: 'Cockroach, termite, bed bug, mosquito and rodent treatment' },
  { key: 'HOME_CLEANING', label: 'Home Cleaning', description: 'Full home, bathroom, kitchen, sofa and carpet cleaning' },
  { key: 'HOME_REPAIR', label: 'Home Repair & Other', description: 'Electrician, plumber, carpenter, painting and everything else' },
] as const;

// Service category keys we know (both catalogue seeds). Anything else is
// guessed from its words below.
const KNOWN_SERVICE_CATEGORIES: Record<string, string> = {
  HOME_APPLIANCES: 'HOME_APPLIANCES',
  AC_REPAIR_SERVICE: 'HOME_APPLIANCES',
  APPLIANCE_REPAIR: 'HOME_APPLIANCES',
  WATER_PURIFIER: 'HOME_APPLIANCES',
  CHIMNEY_KITCHEN: 'HOME_APPLIANCES',
  GEYSER_REPAIR: 'HOME_APPLIANCES',
  PEST_CONTROL: 'PEST_CONTROL',
  HOME_CLEANING: 'HOME_CLEANING',
  HOME_DEEP_CLEANING: 'HOME_CLEANING',
  SOFA_CARPET_CLEANING: 'HOME_CLEANING',
  BATHROOM_KITCHEN_CLEANING: 'HOME_CLEANING',
  BEAUTY_SALOON: 'HIGLOW',
  BLISS_SALON: 'HIGLOW',
  SALON_FOR_WOMEN: 'HIGLOW',
  SALON_FOR_MEN: 'HIGLOW',
  SPA_MASSAGE: 'HIGLOW',
  HELP_NOW: 'CLAPPRO',
  ELECTRICIAN: 'HOME_REPAIR',
  PLUMBER: 'HOME_REPAIR',
  CARPENTER: 'HOME_REPAIR',
  PAINTING_WATERPROOFING: 'HOME_REPAIR',
  CCTV_SECURITY: 'HOME_REPAIR',
  WALL_PANELS: 'HOME_REPAIR',
  PACKERS_MOVERS: 'HOME_REPAIR',
  VEHICLE_CARE: 'HOME_REPAIR',
};

const WORD_RULES: [RegExp, string][] = [
  [/\b(higlow|hi glow|salon|saloon|bliss|beauty|spa|massage|makeup|make up|hair|facial|grooming)\b/, 'HIGLOW'],
  [/\b(clappro|clap pro|help now|helpnow|maid|helper|house help)\b/, 'CLAPPRO'],
  [/\b(pest|termite|rodent|cockroach|mosquito|bed bug)\b/, 'PEST_CONTROL'],
  [/\b(appliances?|ac|air conditioner|refrigerator|fridge|washing machine|microwave|purifier|ro|chimney|geyser|tv|television|cooler|dishwasher)\b/, 'HOME_APPLIANCES'],
  [/\b(home|house|sofa|carpet|bathroom|kitchen|deep|office|tank) (.* )?cleaning\b|^cleaning$/, 'HOME_CLEANING'],
];

/** The business category a service category most likely belongs to, from its key and name. */
export function guessBusinessCategory(key: string, label = ''): string {
  const known = KNOWN_SERVICE_CATEGORIES[key.trim().toUpperCase()];
  if (known) return known;
  const text = `${key.replace(/_/g, ' ')} ${label}`.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return WORD_RULES.find(([rule]) => rule.test(text))?.[1] ?? 'HOME_REPAIR';
}

/** The key saved on a service category, or the guess when none is saved yet. */
export function businessCategoryOfMaster(category: { key: string; label?: string; meta?: unknown }): string {
  const saved = (category.meta as { businessCategory?: unknown } | undefined | null)?.businessCategory;
  return typeof saved === 'string' && saved.trim() ? saved.trim() : guessBusinessCategory(category.key, category.label);
}

/** Business category key of one service; null when the service or its category no longer exists. */
export async function businessCategoryOfService(serviceId: string | Types.ObjectId): Promise<string | null> {
  return (await businessCategoriesOfServices([serviceId])).get(String(serviceId)) ?? null;
}

/** The same for many services at once: service id → business category key. */
export async function businessCategoriesOfServices(serviceIds: (string | Types.ObjectId)[]): Promise<Map<string, string>> {
  const ids = [...new Set(serviceIds.map(String))].filter((id) => Types.ObjectId.isValid(id));
  const result = new Map<string, string>();
  if (!ids.length) return result;
  const services = await ServiceModel.find({ _id: { $in: ids } }).select('categoryId').lean();
  const categories = await MasterModel.find({ _id: { $in: services.map((s) => s.categoryId) }, masterType: 'SERVICE_CATEGORY' }).select('key label meta').lean();
  const keyOf = new Map(categories.map((c) => [String(c._id), businessCategoryOfMaster(c)]));
  for (const service of services) {
    const key = keyOf.get(String(service.categoryId));
    if (key) result.set(String(service._id), key);
  }
  return result;
}

export interface BusinessCategory {
  key: string;
  label: string;
  description?: string;
}

/** Active business categories in display order; the built-in list until the masters exist. */
export async function listBusinessCategories(): Promise<BusinessCategory[]> {
  const rows = await MasterModel.find({ masterType: 'BUSINESS_CATEGORY' }).sort({ sortOrder: 1, label: 1 }).lean();
  if (!rows.length) return DEFAULT_BUSINESS_CATEGORIES.map((c) => ({ ...c }));
  return rows.filter((r) => r.active !== false).map((r) => {
    const description = (r.meta as { description?: unknown } | undefined)?.description;
    return { key: r.key, label: r.label, ...(typeof description === 'string' && description ? { description } : {}) };
  });
}

export async function businessCategoryKeys(): Promise<string[]> {
  return (await listBusinessCategories()).map((c) => c.key);
}
