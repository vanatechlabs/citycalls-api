import { MasterModel, MasterType } from './master.model';
import { NotFoundError, ConflictError } from '../../lib/errors';
import { logActivity } from '../../lib/auditLog';
import { AccessTokenPayload } from '../../lib/jwt';
import { ServiceModel } from '../catalog/catalog.model';
import { CustomerProductModel } from '../customers/customers.model';
import { VendorModel, VendorTechnicianModel } from '../vendors/vendors.model';
import { EmployeeModel } from '../employees/employees.model';
import { VendorSignupModel } from '../vendor-app/vendorApp.model';
import { BranchModel } from '../organization/organization.model';
import { EstimateModel } from '../finance/estimates.model';
import { ProformaInvoiceModel } from '../finance/proformaInvoices.model';
import { InvoiceModel } from '../finance/invoices.model';
import { ServiceVisitModel } from '../field-execution/serviceVisits.model';
import { FileModel } from '../files/files.model';
import { deleteFile as deleteStoredFile } from '../files/files.service';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { createSlotMaster, deleteTimeSlot, updateSlotMaster } from '../time-slots/timeSlots.service';
import { deleteSkill } from '../skills/skills.service';
import { checkServiceCategoryMeta } from '../customer-app/storefront/appCategories.validation';

interface ListParams {
  page: number;
  limit: number;
  active?: boolean;
  parentId?: string;
}

export async function listMasters(masterType: MasterType, params: ListParams) {
  const filter: Record<string, unknown> = { masterType };
  if (params.active !== undefined) filter.active = params.active;
  if (params.parentId) filter.parentId = params.parentId;

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    MasterModel.find(filter).sort({ sortOrder: 1, label: 1 }).skip(skip).limit(params.limit),
    MasterModel.countDocuments(filter),
  ]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

// Keys are unique per master type (master.model.ts index). Checked up front
// so the admin gets a clear 409 instead of a raw duplicate-key 500.
async function assertKeyAvailable(masterType: MasterType, key: unknown, excludeId?: string) {
  if (typeof key !== 'string') return;
  const existing = await MasterModel.findOne({
    masterType,
    key,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  });
  if (existing) {
    throw new ConflictError(`System key "${key}" is already used by "${existing.label}"`, 'DUPLICATE_KEY');
  }
}

export async function createMaster(masterType: MasterType, data: Record<string, unknown>, actor: AccessTokenPayload) {
  await assertKeyAvailable(masterType, data.key);
  // Time slots have rules of their own (no overlaps, India time, bookings that keep their name).
  if (masterType === 'APPOINTMENT_SLOT') return createSlotMaster(data, actor);
  if (masterType === 'SERVICE_CATEGORY') await checkServiceCategoryMeta(data.meta);
  return MasterModel.create({ ...data, masterType });
}

/**
 * A service category is edited from two screens: here and in Customer App →
 * App Storefront. Its meta is saved field by field, so neither wipes what the
 * other one set; null takes a field away.
 */
async function categoryUpdate(id: string, { meta, ...fields }: Record<string, unknown>) {
  if (!meta) return fields;
  await MasterModel.updateOne({ _id: id, meta: null }, { $set: { meta: {} } });
  const entries = Object.entries(meta as Record<string, unknown>).filter(([key]) => /^\w+$/.test(key));
  const kept = entries.filter(([, value]) => value !== null);
  const removed = entries.filter(([, value]) => value === null);
  return {
    $set: { ...fields, ...Object.fromEntries(kept.map(([key, value]) => [`meta.${key}`, value])) },
    ...(removed.length ? { $unset: Object.fromEntries(removed.map(([key]) => [`meta.${key}`, 1])) } : {}),
  };
}

export async function updateMaster(masterType: MasterType, id: string, data: Record<string, unknown>, actor: AccessTokenPayload) {
  await assertKeyAvailable(masterType, data.key, id);
  if (masterType === 'APPOINTMENT_SLOT') return updateSlotMaster(id, data, actor);
  // Partners, jobs, skills and slots store these by key.
  if ((masterType === 'SKILL' || masterType === 'BUSINESS_CATEGORY') && data.key !== undefined && !(await MasterModel.exists({ _id: id, masterType, key: data.key }))) {
    throw new ConflictError('This key is used by partners and jobs, so it can\'t change. Change the name instead.', 'KEY_LOCKED');
  }
  if (masterType === 'SERVICE_CATEGORY') await checkServiceCategoryMeta(data.meta);
  const update = masterType === 'SERVICE_CATEGORY' ? await categoryUpdate(id, data) : data;
  const master = await MasterModel.findOneAndUpdate({ _id: id, masterType }, update, {
    new: true,
    runValidators: true,
  });
  if (!master) throw new NotFoundError('Master entry not found');
  return master;
}

// Every field across the app that stores a Master _id. A master that is
// still referenced from any of these can't be hard-deleted — that would leave
// dangling ids behind (e.g. a Service whose category no longer exists). The
// admin is told what is using it so they can reassign or deactivate instead.
type Countable = { countDocuments(filter: Record<string, unknown>): PromiseLike<number> };
const MASTER_REFERENCES: { model: Countable; field: string; label: string }[] = [
  { model: MasterModel, field: 'parentId', label: 'child master entries' },
  { model: ServiceModel, field: 'categoryId', label: 'services (category)' },
  { model: ServiceModel, field: 'subCategoryId', label: 'services (sub-category)' },
  { model: ServiceModel, field: 'applicableBrandIds', label: 'services (brand)' },
  { model: ServiceModel, field: 'applicableProductTypeIds', label: 'services (product type)' },
  { model: ServiceModel, field: 'complaintTypeIds', label: 'services (complaint type)' },
  { model: ServiceModel, field: 'symptomIds', label: 'services (symptom)' },
  { model: ServiceModel, field: 'defectIds', label: 'services (defect)' },
  { model: ServiceModel, field: 'solutionTypeIds', label: 'services (solution type)' },
  { model: ServiceModel, field: 'taxRateId', label: 'services (tax rate)' },
  { model: CustomerProductModel, field: 'brandId', label: 'customer products (brand)' },
  { model: CustomerProductModel, field: 'productTypeId', label: 'customer products (product type)' },
  { model: VendorModel, field: 'brandsHandled', label: 'vendors (brand)' },
  { model: VendorModel, field: 'productTypesHandled', label: 'vendors (product type)' },
  { model: BranchModel, field: 'serviceCategoryIds', label: 'branches' },
  { model: EstimateModel, field: 'items.partId', label: 'estimates (part)' },
  { model: EstimateModel, field: 'items.taxRateId', label: 'estimates (tax rate)' },
  { model: ProformaInvoiceModel, field: 'items.partId', label: 'proforma invoices (part)' },
  { model: ProformaInvoiceModel, field: 'items.taxRateId', label: 'proforma invoices (tax rate)' },
  { model: InvoiceModel, field: 'items.partId', label: 'invoices (part)' },
  { model: InvoiceModel, field: 'items.taxRateId', label: 'invoices (tax rate)' },
  { model: ServiceVisitModel, field: 'parts.partId', label: 'service visits (part)' },
];

// A business category is stored by its key, not by id.
const BUSINESS_CATEGORY_REFERENCES: { model: Countable; filter: Record<string, unknown>; field: string; label: string }[] = [
  { model: MasterModel, filter: { masterType: 'SERVICE_CATEGORY' }, field: 'meta.businessCategory', label: 'service categories' },
  { model: MasterModel, filter: { masterType: 'SKILL' }, field: 'meta.businessCategories', label: 'skills' },
  { model: MasterModel, filter: { masterType: 'APPOINTMENT_SLOT' }, field: 'meta.businessCategories', label: 'time slots' },
  { model: EmployeeModel, filter: {}, field: 'partnerProfile.businessCategories', label: 'employees' },
  { model: VendorModel, filter: {}, field: 'partnerProfile.businessCategories', label: 'vendors' },
  { model: VendorTechnicianModel, filter: {}, field: 'partnerProfile.businessCategories', label: 'vendor technicians' },
  { model: VendorSignupModel, filter: { status: 'PENDING' }, field: 'partnerProfile.businessCategories', label: 'open applications' },
];

// Permanently removes a master entry (and its attached images). Refuses with
// 409 while anything still references it — deactivating via PATCH
// { active: false } is the way to retire an entry that is in use.
export async function deleteMaster(masterType: MasterType, id: string, actor: AccessTokenPayload) {
  if (masterType === 'APPOINTMENT_SLOT') return deleteTimeSlot(id, actor);
  if (masterType === 'SKILL') return deleteSkill(id, actor);
  const master = await MasterModel.findOne({ _id: id, masterType });
  if (!master) throw new NotFoundError('Master entry not found');

  const usage = await Promise.all([
    ...MASTER_REFERENCES.map(async (ref) => ({
      label: ref.label,
      count: await ref.model.countDocuments({ [ref.field]: master._id }),
    })),
    ...(masterType === 'BUSINESS_CATEGORY' ? BUSINESS_CATEGORY_REFERENCES : []).map(async (ref) => ({
      label: ref.label,
      count: await ref.model.countDocuments({ ...ref.filter, [ref.field]: master.key }),
    })),
  ]);
  const inUse = usage.filter((u) => u.count > 0);
  if (inUse.length > 0) {
    const where = inUse.map((u) => `${u.count} ${u.label}`).join(', ');
    throw new ConflictError(
      `"${master.label}" is in use by ${where}. Remove or reassign those first, or set it to Inactive instead.`,
      'MASTER_IN_USE'
    );
  }

  const files = await FileModel.find({ entityType: 'MASTER', entityId: master._id, deletedAt: { $exists: false } });
  for (const file of files) {
    await deleteStoredFile(file.id, actor);
  }

  await MasterModel.deleteOne({ _id: master._id });

  await logActivity({
    entityType: 'MASTER',
    entityId: master.id,
    user: actor,
    action: 'MASTER_DELETED',
    module: 'config',
    oldValue: { masterType: master.masterType, key: master.key, label: master.label },
  });
}
