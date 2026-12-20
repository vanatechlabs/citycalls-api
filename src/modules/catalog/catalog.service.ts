import { assertServicePriced, effectivePricing } from './servicePricing';
import { ServiceModel } from './catalog.model';
import { BranchModel } from '../organization/organization.model';
import { MasterModel } from '../config/master.model';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { resolveVerticalCategoryIds } from '../../lib/verticals';

// Brands ride on the generic Masters engine (masterType: 'BRAND'), same as
// every other master list — this just gives the admin UI's brand-management
// screen a friendlier response shape than the raw generic /masters/BRAND one.
export async function listBrands() {
  const brands = await MasterModel.find({ masterType: 'BRAND' }).sort({ sortOrder: 1, label: 1 }).lean();
  return brands.map((b) => ({
    id: b._id.toString(),
    key: b.key,
    name: b.label,
    status: b.active ? 'Active' : 'Inactive',
  }));
}

interface ListParams {
  page: number;
  limit: number;
  active?: boolean;
  categoryId?: string;
  productTypeId?: string;
  q?: string;
  vertical?: string;
}

export async function listServices(params: ListParams) {
  const filter: Record<string, unknown> = {};
  if (params.active !== undefined) filter.active = params.active;
  if (params.categoryId && params.categoryId.trim()) {
    filter.categoryId = params.categoryId.trim();
  } else if (params.vertical) {
    filter.categoryId = { $in: await resolveVerticalCategoryIds(params.vertical) };
  }
  if (params.productTypeId) filter.applicableProductTypeIds = params.productTypeId;

  if (params.q && params.q.trim()) {
    const escaped = params.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { name: { $regex: escaped, $options: 'i' } },
      { description: { $regex: escaped, $options: 'i' } },
    ];
  }

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    ServiceModel.find(filter).skip(skip).limit(params.limit).sort({ name: 1 }),
    ServiceModel.countDocuments(filter),
  ]);
  const shaped = await Promise.all(items.map(async service => ({ ...service.toObject(), pricing: await effectivePricing(service) })));
  return { items: shaped, meta: buildPaginationMeta(params.page, params.limit, total) };
}

export async function getService(id: string) {
  const service = await ServiceModel.findById(id);
  if (!service) throw new NotFoundError('Service not found');
  return { ...service.toObject(), pricing: await effectivePricing(service) };
}
export async function getServiceDiagnostics(id: string) {
  const service = await ServiceModel.findById(id)
    .populate('complaintTypeIds', 'key label')
    .populate('symptomIds', 'key label')
    .populate('defectIds', 'key label')
    .populate('solutionTypeIds', 'key label meta')
    .populate('applicableProductTypeIds', 'key label parentId');
  if (!service) throw new NotFoundError('Service not found');
  return {
    complaintTypes: service.complaintTypeIds,
    symptoms: service.symptomIds,
    defects: service.defectIds,
    solutionTypes: service.solutionTypeIds,
    productTypes: service.applicableProductTypeIds,
  };
}

// A sub-category is a SERVICE_CATEGORY whose parent is the service's own
// category. Moving a service to another category drops a sub-category that
// no longer fits unless a new one was sent with it.
async function checkSubCategory(service: InstanceType<typeof ServiceModel>, sentSubCategory: boolean) {
  if (!service.subCategoryId) return;
  const fits = await MasterModel.exists({
    _id: service.subCategoryId,
    masterType: 'SERVICE_CATEGORY',
    parentId: service.categoryId,
  });
  if (fits) return;
  if (sentSubCategory) {
    throw new ValidationError([
      { field: 'subCategoryId', code: 'INVALID', message: 'Pick a sub-category of the chosen category' },
    ]);
  }
  service.set('subCategoryId', undefined);
}

export async function createService(data: Record<string, unknown>) {
  const service = new ServiceModel(data);
  await checkSubCategory(service, data.subCategoryId != null);
  if (service.active) await assertServicePriced(service);
  return service.save();
}

export async function updateService(id: string, data: Record<string, unknown>) {
  const service = await ServiceModel.findById(id);
  if (!service) throw new NotFoundError('Service not found');
  service.set(data);
  await checkSubCategory(service, data.subCategoryId != null);
  if (service.active) await assertServicePriced(service);
  return service.save();
}

export async function bulkChangeCategory(ids: string[], categoryId: string) {
  const category = await MasterModel.findOne({ _id: categoryId, masterType: 'SERVICE_CATEGORY' }).select('_id');
  if (!category) throw new NotFoundError('Category not found');
  // Services that really move lose a sub-category of their old category.
  const [result, matched] = await Promise.all([
    ServiceModel.updateMany(
      { _id: { $in: ids }, categoryId: { $ne: categoryId } },
      { $set: { categoryId }, $unset: { subCategoryId: 1 } }
    ),
    ServiceModel.countDocuments({ _id: { $in: ids } }),
  ]);
  return { matched, modified: result.modifiedCount };
}
const CATEGORY_KEYS_WITHOUT_DIAGNOSTICS = ['BEAUTY_SALOON', 'HELP_NOW'];

export async function clearUnusedDiagnosticLinks() {
  const categories = await MasterModel.find({
    masterType: 'SERVICE_CATEGORY',
    $or: [{ key: { $in: CATEGORY_KEYS_WITHOUT_DIAGNOSTICS } }, { 'meta.vertical': 'BEAUTY' }],
  }).select('_id');
  const result = await ServiceModel.updateMany(
    {
      categoryId: { $in: categories.map((c) => c._id) },
      $or: [
        { complaintTypeIds: { $not: { $size: 0 } } },
        { symptomIds: { $not: { $size: 0 } } },
        { defectIds: { $not: { $size: 0 } } },
        { solutionTypeIds: { $not: { $size: 0 } } },
      ],
    },
    { $set: { complaintTypeIds: [], symptomIds: [], defectIds: [], solutionTypeIds: [] } }
  );
  return { categories: categories.length, cleared: result.modifiedCount };
}

export async function deleteService(id: string) {
  const service = await ServiceModel.findByIdAndDelete(id);
  if (!service) throw new NotFoundError('Service not found');
}

// Per docs/06-complete-workflow-document.md Stage 1: check pin-code coverage
// before allowing the customer app to progress past service selection.
export async function checkCoverage(serviceId: string, pinCode: string) {
  const service = await ServiceModel.findById(serviceId);
  if (!service || !service.active) {
    return { serviceable: false, reason: 'SERVICE_NOT_ACTIVE' };
  }

  const branch = await BranchModel.findOne({
    active: true,
    'coverage.pinCodes': pinCode,
    serviceCategoryIds: service.categoryId,
  }).select('_id name code');

  if (!branch) {
    return { serviceable: false, reason: 'PIN_CODE_NOT_SERVICEABLE' };
  }

  return { serviceable: true, branchId: branch._id, branchName: branch.name };
}
