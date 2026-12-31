import { saveEstimateWithSync } from './estimateSync';
import { InvoiceModel } from './invoices.model';
import { ProformaInvoiceModel } from './proformaInvoices.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { assertFinanceAccess, assertFinanceStaff, financeFilter } from './financeAccess';
import { assertVisitCanBeBilled } from './freeVisit';
import { EstimateModel } from './estimates.model';
import { BranchModel } from '../organization/organization.model';
import { CustomerModel } from '../customers/customers.model';
import { NotFoundError, ConflictError, ForbiddenError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { getNextNumber, currentFinancialYear } from '../../lib/numbering';
import { computeDocumentTotals } from '../../lib/financialTotals';
import { assertValidTransition } from '../../lib/statusEngine';
import { generateDocumentPdf } from '../../lib/pdfGenerator';
import { trigger } from '../../lib/notifications';
import { notifyJobAssignee } from '../../lib/jobNotifications';
import { logActivity } from '../../lib/auditLog';
import { AccessTokenPayload } from '../../lib/jwt';
import { DataScope } from '../users/users.types';
import { isCustomerRole, resolveOwnCustomerId } from '../../lib/ownCustomerScope';
import { restrictToOwnJobs, isFieldRole } from '../../lib/ownFieldScope';
import { priceFromCatalog, assertPartsAllowed } from '../../lib/partCatalog';
import { FileModel } from '../files/files.model';

interface LineItemInput {
  description: string;
  partId?: string;
  qty: number;
  unitPrice: number;
  taxRateId?: string;
}

interface CreateEstimateInput {
  customerId: string;
  branchId: string;
  serviceRequestId?: string;
  leadId?: string;
  items: LineItemInput[];
  discount?: number;
  validUntil?: Date;
}
async function resolveGstStates(branchId: string, customerId: string): Promise<{ branchState: string; customerState: string }> {
  const [branch, customer] = await Promise.all([BranchModel.findById(branchId), CustomerModel.findById(customerId)]);
  const branchState = branch?.registeredAddress?.state ?? '';
  const customerAddress = customer?.addresses.find((a) => a.isDefault) ?? customer?.addresses[0];
  const customerState = customerAddress?.state ?? branchState; // no address on file -> assume intra-state rather than block document creation
  return { branchState, customerState };
}

const VENDOR_FIELD_ROLES = ['VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN'];

export async function createEstimate(input: CreateEstimateInput, actor: AccessTokenPayload) {
  assertFinanceStaff(actor);
  await assertFinanceAccess(input, actor);
  let kind: 'PRIMARY' | 'ADDITIONAL' = 'PRIMARY';
  let bookingLines: LineItemInput[] = [];
  if (input.serviceRequestId) {
    const job = await ServiceRequestModel.findById(input.serviceRequestId);
    if (await InvoiceModel.exists({ serviceRequestId: input.serviceRequestId, status: { $ne: 'CANCELLED' } })) throw new ConflictError('Invoice already issued. Use a debit/credit note or a new request.', 'INVOICE_ALREADY_ISSUED');
    if (job && (['ESTIMATE_APPROVED', 'WORK_STARTED', 'WORK_IN_PROGRESS', 'ON_HOLD', 'PARTS_PENDING'].includes(job.status) || await EstimateModel.exists({ serviceRequestId: input.serviceRequestId, status: { $in: ['APPROVED', 'CONVERTED'] } }))) kind = 'ADDITIONAL';
    if (!job || job.customerId.toString() !== input.customerId || job.branchId?.toString() !== input.branchId) throw new ConflictError('Estimate must match the booked customer and branch', 'JOB_MISMATCH');
    // Estimates exist for repairs that need parts. A fixed-price booking is
    // billed and paid straight from its booked price — field staff never
    // raise one there (the office still can, for agreed extras).
    if (isFieldRole(actor.role) && job.bookingPrice && job.bookingPrice.mode !== 'ESTIMATE') {
      throw new ConflictError('This booking has a fixed price. Create the invoice and collect payment directly — no estimate needed.', 'ESTIMATE_NOT_NEEDED');
    }
    // The repair's first estimate carries the service charge the customer
    // booked at (per appliance), so the bill made from it includes it. The
    // field app shows these lines but never sends them — they come from the
    // booking, at the booked price, added here once.
    if (isFieldRole(actor.role) && kind === 'PRIMARY' && job.bookingPrice?.mode === 'ESTIMATE') {
      bookingLines = (job.bookingPrice.items ?? [])
        .filter((i) => i.qty > 0 && i.unitPrice > 0)
        .map((i) => ({ description: i.description, qty: i.qty, unitPrice: i.unitPrice, taxRateId: i.taxRateId }));
    }
  }
  // Field staff quote parts at the office's catalog price; only office
  // staff may write free-priced lines.
  if (isFieldRole(actor.role)) {
    const partLines = input.items.filter(item => item.partId);
    if (partLines.length && input.serviceRequestId) assertPartsAllowed(await ServiceRequestModel.findById(input.serviceRequestId).select('bookingPrice').lean() as { bookingPrice?: { mode?: string } } | null);
    const priced = await priceFromCatalog(partLines);
    input.items = input.items.map(item => (item.partId ? priced[partLines.indexOf(item)] : item)) as LineItemInput[];
    input.items = input.items.map(item => ({ ...item, partId: item.partId?.toString() }));
  }
  if (bookingLines.length) input.items = [...bookingLines, ...input.items];
  const { branchState, customerState } = await resolveGstStates(input.branchId, input.customerId);
  const totals = await computeDocumentTotals(input.items, input.discount ?? 0, branchState, customerState);
  await assertVisitCanBeBilled(input.serviceRequestId, totals.total);

  const number = await getNextNumber('ESTIMATE', input.branchId);

  const estimate = new EstimateModel({
    kind,
    number,
    serviceRequestId: input.serviceRequestId,
    leadId: input.leadId,
    customerId: input.customerId,
    branchId: input.branchId,
    financialYear: currentFinancialYear(),
    items: totals.items,
    subtotal: totals.subtotal,
    taxBreakup: totals.taxBreakup,
    discount: input.discount ?? 0,
    roundOff: totals.roundOff,
    total: totals.total,
    validUntil: input.validUntil,
  });

  // Every field estimate now goes to the customer to approve — in the
  // customer app, or on site with their signature (approveEstimateOnSite).
  // No office step either way.
  await saveEstimateWithSync(estimate, actor);
  if (input.serviceRequestId) await ProformaInvoiceModel.updateMany({ serviceRequestId: input.serviceRequestId, status: { $in: ['DRAFT', 'SHARED', 'ACCEPTED'] } }, { $set: { status: 'CANCELLED' } });
  await logActivity({
    entityType: 'ESTIMATE',
    entityId: estimate._id.toString(),
    user: actor,
    action: 'CREATED',
    module: 'finance',
    newValue: { number, total: totals.total },
  });


  return estimate;
}

export async function listEstimates(
  params: { page: number; limit: number; status?: string; customerId?: string; serviceRequestId?: string },
  scope: DataScope,
  user: AccessTokenPayload
) {
  const filter: Record<string, unknown> = {};
  if (params.status) filter.status = params.status;
  if (params.customerId) filter.customerId = params.customerId;
  if (params.serviceRequestId) filter.serviceRequestId = params.serviceRequestId;
  if (scope === 'BRANCH' && user.branchId) filter.branchId = user.branchId;
  if (scope === 'OWN' && isCustomerRole(user.role)) {
    const ownId = await resolveOwnCustomerId(user.sub);
    filter.customerId = ownId ?? null;
  }
  // Field technicians (OWN scope): only estimates on jobs assigned to them.
  await restrictToOwnJobs(filter, scope, user, params.serviceRequestId);

  // Both must hold. Merging the access rule into `filter` used to replace
  // the job asked for with "any of my jobs", so a technician opening one job
  // got the estimates/bills of all their jobs.
  const scoped = { $and: [filter, await financeFilter(user)] };
  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    EstimateModel.find(scoped).skip(skip).limit(params.limit).sort({ createdAt: -1 }),
    EstimateModel.countDocuments(scoped),
  ]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

// The caller must be passed: without it every read failed with
// "Authentication required" (the field app's Create Final Invoice did).
export async function getEstimate(id: string, actor: AccessTokenPayload) {
  const estimate = await EstimateModel.findById(id);
  if (!estimate) throw new NotFoundError('Estimate not found');
  await assertFinanceAccess(estimate, actor);
  return estimate;
}

// CUSTOMER/BUSINESS_CUSTOMER's finance.edit/view grant is always OWN scope
// (scripts/seed.ts) — no other scope value applies to those roles for this
// permission, so this doesn't need req.scope threaded through on top of the
// role check itself.

export async function shareEstimate(id: string, channels: string[], actor: AccessTokenPayload) {
  const estimate = await EstimateModel.findById(id);
  if (!estimate) throw new NotFoundError('Estimate not found');

  assertFinanceStaff(actor);
  await assertFinanceAccess(estimate, actor);
  if (estimate.status === 'SHARED') { await saveEstimateWithSync(estimate, actor); return estimate; }
  // Already approved on creation (vendor estimate) — nothing left to share.
  // Older app builds still call share right after creating; answer, don't fail.
  if (['APPROVED', 'CONVERTED'].includes(estimate.status)) return estimate;
  // Vendor owners/managers raise estimates in the field too; the seeded
  // table only lists VENDOR_TECHNICIAN, so they are checked here instead.
  if (VENDOR_FIELD_ROLES.includes(actor.role)) {
    if (estimate.status !== 'DRAFT') throw new ConflictError('Only a draft estimate can be sent to the customer', 'ESTIMATE_NOT_DRAFT');
  } else {
    assertValidTransition('ESTIMATE', estimate.status, 'SHARED', actor.role);
  }

  estimate.pdfUrl = await generateDocumentPdf('ESTIMATE', id);
  estimate.status = 'SHARED';
  estimate.sentVia = channels;
  await saveEstimateWithSync(estimate, actor);

  // Customer message goes out after the reply (trigger never throws here),
  // so the technician's button doesn't wait on WhatsApp/SMS/email.
  void trigger('ESTIMATE_SHARED', {
    recipient: { customerId: estimate.customerId.toString() },
    variables: { estimateId: id, number: estimate.number, total: estimate.total, ...(estimate.serviceRequestId ? { serviceRequestId: estimate.serviceRequestId.toString() } : {}) },
  });

  return estimate;
}

/** Job statuses where the bill is already made: an old estimate can't be approved any more. */
const BILLED_JOB_STATUSES = ['PAYMENT_PENDING', 'PARTIALLY_PAID', 'PAID', 'FOLLOW_UP_PENDING', 'HAPPY_CALL_PENDING', 'CLOSED', 'CANCELLED'];

async function assertJobNotBilled(serviceRequestId?: unknown) {
  if (!serviceRequestId) return;
  const job = await ServiceRequestModel.findById(serviceRequestId).select('status').lean();
  if (job && BILLED_JOB_STATUSES.includes(job.status)) {
    throw new ConflictError('This job is already billed, so this old estimate can no longer be approved. Ask the office to add any extra work to the bill.', 'JOB_ALREADY_BILLED');
  }
}

export async function respondToEstimate(id: string, approve: boolean, actor: AccessTokenPayload) {
  const estimate = await EstimateModel.findById(id);
  if (!estimate) throw new NotFoundError('Estimate not found');
  await assertFinanceAccess(estimate, actor);

  const toStatus = approve ? 'APPROVED' : 'REJECTED';
  if (estimate.status === toStatus) { await saveEstimateWithSync(estimate, actor); return estimate; }
  // Only the customer says yes to their own bill — in the customer app, or
  // by signing on the technician's phone (approveEstimateOnSite). The office
  // (super admin included) may withdraw an estimate but never approve one.
  if (approve && !isCustomerRole(actor.role)) {
    throw new ForbiddenError("Only the customer can approve an estimate — in the CityCalls app, or by signing on the technician's phone.");
  }
  if (approve) await assertJobNotBilled(estimate.serviceRequestId);
  assertValidTransition('ESTIMATE', estimate.status, toStatus, actor.role);

  estimate.status = toStatus;
  if (approve) {
    estimate.approvedBy = actor.sub as never;
    estimate.approvedAt = new Date();
    estimate.approvedVia = isCustomerRole(actor.role) ? 'CUSTOMER_APP' : 'OFFICE';
  } else {
    estimate.rejectedAt = new Date();
  }
  await saveEstimateWithSync(estimate, actor);

  await logActivity({
    entityType: 'ESTIMATE',
    entityId: id,
    user: actor,
    action: approve ? 'APPROVED' : 'REJECTED',
    module: 'finance',
  });

  // The technician waiting on site hears the answer straight away.
  if (estimate.serviceRequestId) {
    void notifyJobAssignee(estimate.serviceRequestId.toString(), approve ? 'JOB_ESTIMATE_APPROVED' : 'JOB_ESTIMATE_DECLINED', {
      estimateNumber: estimate.number, total: estimate.total,
    }, { exceptUserId: actor.sub });
  }

  return estimate;
}

/**
 * The customer approves on the technician's phone with their signature —
 * for customers without the app. The signature must already be uploaded
 * against this job (category SIGNATURE); field staff can only do this on
 * jobs they can see (assertFinanceAccess).
 */
export async function approveEstimateOnSite(id: string, signatureUrl: string, actor: AccessTokenPayload) {
  const estimate = await EstimateModel.findById(id);
  if (!estimate) throw new NotFoundError('Estimate not found');
  if (!isFieldRole(actor.role)) throw new ConflictError('On-site approval is for the technician at the job', 'ON_SITE_ONLY');
  await assertFinanceAccess(estimate, actor);
  if (estimate.status === 'APPROVED' || estimate.status === 'CONVERTED') return estimate;
  if (!['DRAFT', 'SHARED'].includes(estimate.status)) throw new ConflictError(`This estimate is ${estimate.status.toLowerCase()} — make a new one`, 'ESTIMATE_NOT_OPEN');
  if (!estimate.serviceRequestId) throw new ConflictError('This estimate is not linked to a job', 'ESTIMATE_NO_JOB');
  await assertJobNotBilled(estimate.serviceRequestId);
  const signed = await FileModel.exists({ entityType: 'SERVICE_REQUEST', entityId: estimate.serviceRequestId.toString(), category: 'SIGNATURE', url: signatureUrl, deletedAt: { $exists: false } });
  if (!signed) throw new ConflictError("Upload the customer's signature for this job first", 'SIGNATURE_REQUIRED');

  estimate.status = 'APPROVED';
  estimate.approvedBy = actor.sub as never;
  estimate.approvedAt = new Date();
  estimate.approvedVia = 'ON_SITE_SIGNATURE';
  estimate.approvalSignatureUrl = signatureUrl;
  if (!estimate.pdfUrl) estimate.pdfUrl = await generateDocumentPdf('ESTIMATE', id);
  await saveEstimateWithSync(estimate, actor);
  await logActivity({ entityType: 'ESTIMATE', entityId: id, user: actor, action: 'APPROVED_ON_SITE', module: 'finance', newValue: { signatureUrl } });
  void trigger('ESTIMATE_CONFIRMED', {
    recipient: { customerId: estimate.customerId.toString() },
    variables: { estimateId: id, number: estimate.number, total: estimate.total, ...(estimate.serviceRequestId ? { serviceRequestId: estimate.serviceRequestId.toString() } : {}) },
  });
  return estimate;
}

// A rejected/expired Estimate never silently becomes usable data elsewhere —
// conversion is a distinct, auditable step (docs/16-pdf-and-financial-documents.md,
// conversion chain diagram).
export async function assertConvertible(id: string) {
  const estimate = await EstimateModel.findById(id);
  if (!estimate) throw new NotFoundError('Estimate not found');
  if (estimate.status !== 'APPROVED') {
    throw new ConflictError('Only an approved estimate can be converted', 'ESTIMATE_NOT_APPROVED');
  }
  return estimate;
}

export async function markConverted(id: string, actor: AccessTokenPayload) {
  const estimate = await EstimateModel.findById(id);
  if (!estimate) throw new NotFoundError('Estimate not found');
  if (estimate.status === 'CONVERTED') return;
  assertValidTransition('ESTIMATE', estimate.status, 'CONVERTED', actor.role);
  estimate.status = 'CONVERTED';
  await estimate.save();
}

export { resolveGstStates };
