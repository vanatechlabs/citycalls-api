import { InvoiceModel } from '../finance/invoices.model';
import { EstimateModel } from '../finance/estimates.model';
import mongoose, { ClientSession } from 'mongoose';
import { indiaDay } from '../../lib/indiaDate';
import { BookingPrice, quoteService } from '../catalog/servicePricing';
import { getCheckoutSettings } from '../customer-app/storefront/storefront.service';
import { ServiceVisitModel } from '../field-execution/serviceVisits.model';
import { Types } from 'mongoose';
import { ServiceRequestModel, ServiceRequestStatus, AssigneeType, IServiceRequest } from './serviceRequests.model';
import { AssignmentHistoryModel } from './assignmentHistory.model';
import { ActivityLogModel } from '../audit/activityLog.model';
import { ServiceModel } from '../catalog/catalog.model';
import { BranchModel, IBranch, SubBranchModel } from '../organization/organization.model';
import { EmployeeModel } from '../employees/employees.model';
import { TeamModel } from '../organization/organization.model';
import { VendorModel } from '../vendors/vendors.model';
import { NotFoundError, ConflictError, AppError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { getNextNumber } from '../../lib/numbering';
import { assertValidTransition, getAllowedTransitions } from '../../lib/statusEngine';
import { addBusinessMinutes } from '../../lib/businessCalendar';
import { logActivity } from '../../lib/auditLog';
import { trigger } from '../../lib/notifications';
import { notifyJobAssignee } from '../../lib/jobNotifications';
import { emitServiceRequestStatusChanged } from '../../realtime';
import { AccessTokenPayload } from '../../lib/jwt';
import { DataScope } from '../users/users.types';
import { CustomerModel, CustomerProductModel } from '../customers/customers.model';
import { OtpModel } from '../auth/otp.model';
import crypto from 'crypto';
import { UnauthorizedError } from '../../lib/errors';
import { resolveVerticalServiceIds } from '../../lib/verticals';
import { assertSlotAvailable } from '../appointment-slots/appointmentSlots.service';
import { env } from '../../config/env';
import { isWhatsAppEnabled } from '../../lib/whatsappAdapter';
import { AWAITING_ACCEPT } from '../dispatch/acceptWindow';
import { afterStatusChange, applyStatus, backInQueue, ChangeSource, logSystemStep, sourceOf } from './jobLifecycle';
import { isFreeRepeatVisit } from '../finance/freeVisit';
import { visitWindow } from '../dispatch/visitWindow';
import { statusAfterMove } from './officeRules';
import { AssignInput, assignJob, DispatchLocation } from '../dispatch/dispatch.service';

const TERMINAL_ROLES_WITH_BYPASS = ['SUPER_ADMIN', 'ADMIN'];

interface ListParams {
  page: number;
  limit: number;
  status?: string;
  status_in?: string;
  branchId?: string;
  assigneeId?: string;
  priority?: string;
  customerId?: string;
  q?: string;
  vertical?: string;
  quitRequested?: 'true' | 'false';
}

const CUSTOMER_ROLES_FOR_SCOPE = ['CUSTOMER', 'BUSINESS_CUSTOMER'];
const EMPLOYEE_ROLES_FOR_SCOPE = ['EMPLOYEE', 'TECHNICIAN'];
// Outsourced vendor staff. VENDOR_OWNER/VENDOR_MANAGER get dataScope 'VENDOR'
// on serviceRequests (scripts/seed.ts); VENDOR_TECHNICIAN gets 'OWN' but a job
// is assigned to the Vendor company as a whole (assigneeType 'VENDOR',
// assigneeId = Vendor._id — there's no per-technician sub-assignment in the
// data model), so "my jobs" for a vendor technician means the same thing as
// "my company's jobs" for the owner/manager: everything assigned to their vendorId.
const VENDOR_ROLES_FOR_SCOPE = ['VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN'];

export async function listServiceRequests(params: ListParams, scope: DataScope, user: AccessTokenPayload) {
  const filter: Record<string, unknown> = {};
  if (params.status) filter.status = params.status;
  if (params.status_in) filter.status = { $in: params.status_in.split(',') };
  if (params.branchId) filter.branchId = params.branchId;
  if (params.assigneeId) filter.assigneeId = params.assigneeId;
  if (params.priority) filter.priority = params.priority;
  if (params.customerId) filter.customerId = params.customerId;
  if (params.quitRequested === 'true') filter['quitRequest.at'] = { $exists: true };
  const q = params.q?.trim().slice(0, 60);
  if (q) {
    // Booking number, customer name / mobile, or city. Escaped: the text is
    // the user's, not a pattern.
    const rx = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    const customers = await CustomerModel.find({ $or: [{ name: rx }, { 'contacts.mobile': rx }] }).select('_id').limit(200);
    filter.$or = [
      { number: rx },
      { 'addressSnapshot.city': rx },
      ...(customers.length ? [{ customerId: { $in: customers.map(c => c._id) } }] : []),
    ];
  }
  if (params.vertical) filter.serviceId = { $in: await resolveVerticalServiceIds(params.vertical) };
  if (scope === 'BRANCH') filter.branchId = user.branchId ?? null;
  if (scope === 'SUB_BRANCH') filter.subBranchId = user.subBranchId ?? null;
  if (scope === 'OWN' && CUSTOMER_ROLES_FOR_SCOPE.includes(user.role)) {
    const ownCustomer = await CustomerModel.findOne({ userId: user.sub }).select('_id');
    filter.customerId = ownCustomer ? ownCustomer._id : null;
  }
  // Vendor-mobile's "My Jobs" list — a technician's own assigned jobs only,
  // never trusting a client-supplied assigneeId for this. employeeId comes
  // from the JWT (resolved at login, auth.service.ts's issueTokens), not the
  // Employee._id a caller could pass in params.
  if (scope === 'OWN' && EMPLOYEE_ROLES_FOR_SCOPE.includes(user.role)) {
    filter.assigneeType = 'EMPLOYEE';
    filter.assigneeId = user.employeeId ?? null;
  }
  // Outsourced vendor staff — 'VENDOR' scope (owner/manager) and 'OWN' scope
  // (technician) both resolve to the same thing, per the VENDOR_ROLES_FOR_SCOPE
  // comment above. vendorId comes from the JWT (resolved at login), never a
  // client-supplied param, same reasoning as the EMPLOYEE case.
  if ((scope === 'VENDOR' || scope === 'OWN') && VENDOR_ROLES_FOR_SCOPE.includes(user.role)) {
    filter.assigneeType = 'VENDOR';
    filter.assigneeId = user.vendorId ?? null;
    if (user.role === 'VENDOR_TECHNICIAN') filter.vendorTechnicianUserId = user.sub;
  }

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    ServiceRequestModel.find(filter)
      .populate<{ customerId: { _id: Types.ObjectId; name: string; contacts: { mobile: string; isPrimary: boolean }[] } | null }>('customerId', 'name contacts')
      .populate<{ serviceId: { _id: Types.ObjectId; name: string } | null }>('serviceId', 'name')
      .skip(skip)
      .limit(params.limit)
      .sort({ createdAt: -1 }),
    ServiceRequestModel.countDocuments(filter),
  ]);

  const nameByAssignee = await resolveAssigneeNames(
    items.filter((i): i is typeof i & { assigneeType: AssigneeType; assigneeId: Types.ObjectId } => !!i.assigneeType && !!i.assigneeId)
  );

  const shaped = items.map((item) => {
    const obj = item.toObject();
    const customer = obj.customerId as unknown as { _id: Types.ObjectId; name: string; contacts: { mobile: string; isPrimary: boolean }[] } | null;
    const service = obj.serviceId as unknown as { _id: Types.ObjectId; name: string; mandatoryChecklist?: string[] } | null;
    return {
      ...obj,
      customerId: customer?._id,
      customer: customer ? { name: customer.name, mobile: customer.contacts.find((c) => c.isPrimary)?.mobile ?? customer.contacts[0]?.mobile } : null,
      serviceId: service?._id,
      service: service ? { _id: service._id, name: service.name, mandatoryChecklist: service.mandatoryChecklist ?? [] } : null,
      assignee:
        item.assigneeType && item.assigneeId
          ? { type: item.assigneeType, name: nameByAssignee.get(`${item.assigneeType}:${item.assigneeId.toString()}`) ?? null }
          : null,
    };
  });

  return { items: shaped, meta: buildPaginationMeta(params.page, params.limit, total) };
}

// Resolves display names for whatever assigneeId values currently point at —
// the model each refers to depends entirely on assigneeType, so there's no
// single populate() that covers all six ASSIGNEE_TYPES. Batches by type
// (one findMany per type present) rather than one query per row.
export async function resolveAssigneeNames(
  entries: { assigneeType: AssigneeType; assigneeId: Types.ObjectId }[]
): Promise<Map<string, string>> {
  const idsByType = new Map<AssigneeType, Set<string>>();
  for (const e of entries) {
    if (!idsByType.has(e.assigneeType)) idsByType.set(e.assigneeType, new Set());
    idsByType.get(e.assigneeType)!.add(e.assigneeId.toString());
  }

  const result = new Map<string, string>();
  for (const [type, idSet] of idsByType) {
    const ids = Array.from(idSet);
    switch (type) {
      case 'EMPLOYEE': {
        const employees = await EmployeeModel.find({ _id: { $in: ids } }).populate<{ userId: { name: string } }>('userId', 'name');
        for (const e of employees) result.set(`EMPLOYEE:${e._id.toString()}`, e.userId?.name ?? '');
        break;
      }
      case 'VENDOR': {
        const vendors = await VendorModel.find({ _id: { $in: ids } });
        for (const v of vendors) result.set(`VENDOR:${v._id.toString()}`, v.companyName);
        break;
      }
      case 'TEAM': {
        const teams = await TeamModel.find({ _id: { $in: ids } });
        for (const t of teams) result.set(`TEAM:${t._id.toString()}`, t.name);
        break;
      }
      case 'BRANCH': {
        const branches = await BranchModel.find({ _id: { $in: ids } });
        for (const b of branches) result.set(`BRANCH:${b._id.toString()}`, b.name);
        break;
      }
      case 'SUB_BRANCH': {
        const subBranches = await SubBranchModel.find({ _id: { $in: ids } });
        for (const sb of subBranches) result.set(`SUB_BRANCH:${sb._id.toString()}`, sb.name);
        break;
      }
      case 'OUTSOURCED_PARTNER':
        // No dedicated OutsourcedPartner model exists yet — a documented gap,
        // not a fabricated name.
        break;
    }
  }
  return result;
}

export async function getServiceRequest(id: string) {
  const sr = await ServiceRequestModel.findById(id)
    .populate<{ customerId: { name: string; contacts: { mobile: string; isPrimary: boolean }[] } }>('customerId', 'name contacts')
    .populate<{ serviceId: { name: string; mandatoryChecklist: string[]; requiredImages?: { before?: number; after?: number } } }>('serviceId', 'name mandatoryChecklist requiredImages')
    .populate<{ createdBy: { name: string } }>('createdBy', 'name')
    .populate<{
      customerProductId: { brandId: { label: string }; productTypeId: { label: string }; modelNumber?: string; purchaseDate?: Date; warrantyExpiresAt?: Date } | null;
    }>({
      path: 'customerProductId',
      populate: [
        { path: 'brandId', select: 'label' },
        { path: 'productTypeId', select: 'label' },
      ],
    });
  if (!sr) throw new NotFoundError('Service request not found');

  const assigneeName =
    sr.assigneeType && sr.assigneeId
      ? (await resolveAssigneeNames([{ assigneeType: sr.assigneeType, assigneeId: sr.assigneeId }])).get(`${sr.assigneeType}:${sr.assigneeId.toString()}`) ?? null
      : null;

  const obj = sr.toObject();
  const customer = obj.customerId as unknown as { _id: Types.ObjectId; name: string; contacts: { mobile: string; isPrimary: boolean }[] } | null;
  const service = obj.serviceId as unknown as { _id: Types.ObjectId; name: string; mandatoryChecklist?: string[]; requiredImages?: { before?: number; after?: number } } | null;
  const createdByUser = obj.createdBy as unknown as { name: string } | null;
  const customerProduct = obj.customerProductId as unknown as {
    brandId: { label: string };
    productTypeId: { label: string };
    modelNumber?: string;
    purchaseDate?: Date;
    warrantyExpiresAt?: Date;
  } | null;

  return {
    ...obj,
    customerId: customer?._id,
    serviceId: service?._id,
    customer: customer ? { name: customer.name, mobile: customer.contacts.find((c) => c.isPrimary)?.mobile ?? customer.contacts[0]?.mobile } : null,
    // What SERVICE_COMPLETED will insist on, so the app can ask for it up
    // front instead of failing after the customer has signed.
    service: service ? { _id: service._id, name: service.name, mandatoryChecklist: service.mandatoryChecklist ?? [], requiredImages: { before: service.requiredImages?.before ?? 0, after: service.requiredImages?.after ?? 0 } } : null,
    createdByName: createdByUser?.name ?? null,
    customerProduct: customerProduct
      ? {
        brand: customerProduct.brandId?.label,
        productType: customerProduct.productTypeId?.label,
        modelNumber: customerProduct.modelNumber,
        purchaseDate: customerProduct.purchaseDate,
        warrantyExpiresAt: customerProduct.warrantyExpiresAt,
      }
      : null,
    assignee: sr.assigneeType && assigneeName ? { type: sr.assigneeType, name: assigneeName } : null,
  };
}
export async function assertOwnServiceRequestAccess(
  sr: { customerId?: unknown; assigneeType?: unknown; assigneeId?: unknown; vendorTechnicianUserId?: unknown; branchId?: unknown; subBranchId?: unknown },
  scope: DataScope,
  user: AccessTokenPayload
): Promise<void> {
  if (user.role === 'VENDOR_TECHNICIAN' && sr.vendorTechnicianUserId?.toString() !== user.sub) throw new NotFoundError('Service request not found');
  if (scope === 'BRANCH' && (!user.branchId || sr.branchId?.toString() !== user.branchId)) throw new NotFoundError('Service request not found');
  if (scope === 'SUB_BRANCH' && (!user.subBranchId || sr.subBranchId?.toString() !== user.subBranchId)) throw new NotFoundError('Service request not found');
  // VENDOR_OWNER/VENDOR_MANAGER get dataScope 'VENDOR' (not 'OWN') on
  // serviceRequests (scripts/seed.ts) — must be checked here too, or a
  // single-record fetch by ID bypasses the vendor-scoping listServiceRequests
  // enforces on the list endpoint.
  if (scope === 'VENDOR' && VENDOR_ROLES_FOR_SCOPE.includes(user.role)) {
    const srAssigneeId = (sr.assigneeId as { toString(): string } | undefined)?.toString();
    if (sr.assigneeType !== 'VENDOR' || !user.vendorId || srAssigneeId !== user.vendorId) {
      throw new NotFoundError('Service request not found');
    }
    return;
  }

  if (scope !== 'OWN') return;

  if (CUSTOMER_ROLES_FOR_SCOPE.includes(user.role)) {
    const ownCustomer = await CustomerModel.findOne({ userId: user.sub }).select('_id');
    const ownId = ownCustomer?._id?.toString();
    const srCustomerId = (sr.customerId as { toString(): string } | undefined)?.toString();
    if (!ownId || srCustomerId !== ownId) {
      throw new NotFoundError('Service request not found');
    }
    return;
  }

  if (EMPLOYEE_ROLES_FOR_SCOPE.includes(user.role)) {
    const srAssigneeId = (sr.assigneeId as { toString(): string } | undefined)?.toString();
    if (sr.assigneeType !== 'EMPLOYEE' || !user.employeeId || srAssigneeId !== user.employeeId) {
      throw new NotFoundError('Service request not found');
    }
    return;
  }

  if (VENDOR_ROLES_FOR_SCOPE.includes(user.role)) {
    const srAssigneeId = (sr.assigneeId as { toString(): string } | undefined)?.toString();
    if (sr.assigneeType !== 'VENDOR' || !user.vendorId || srAssigneeId !== user.vendorId) {
      throw new NotFoundError('Service request not found');
    }
  }
}
async function resolveBranch(service: { categoryId: Types.ObjectId }, pinCode: string): Promise<IBranch | null> {

  return BranchModel.findOne({
    active: true,
    'coverage.pinCodes': pinCode,
    serviceCategoryIds: service.categoryId,
  });
}

type BookingPriceInput = {
  addressSnapshot: { pinCode: string; state?: string };
  hours?: number;
  helpers?: number;
  quantity?: number;
  optionKey?: string;
  customerProductIds?: string[];
};

/** Appliances booked in one visit: one unit of the service charge each. */
function bookingQuantity(data: BookingPriceInput) {
  return data.customerProductIds?.length || data.quantity || 1;
}

export async function quoteBooking(serviceId: string, data: BookingPriceInput, requireCoverage: boolean) {
  const service = await ServiceModel.findById(serviceId);
  if (!service?.active) throw new NotFoundError('Active service not found');
  const branch = await resolveBranch(service, data.addressSnapshot.pinCode);
  if (!branch && requireCoverage) throw new ConflictError('Address is outside service coverage', 'NOT_SERVICEABLE');
  const bookingPrice = await quoteService(service, { hours: data.hours, helpers: data.helpers, optionKey: data.optionKey, quantity: bookingQuantity(data) }, {
    branchState: branch?.registeredAddress?.state ?? '',
    customerState: data.addressSnapshot.state ?? '',
  });
  return { service, branch, bookingPrice };
}

export type BookingInput = Record<string, unknown> & { addressSnapshot: { pinCode: string; state?: string; country?: string } };

/**
 * Everything a booking must pass before money or a job is created: live
 * price, coverage, the customer's own matching appliances and a complete
 * schedule. Shared by pay-after-service bookings and online checkout.
 */
export async function prepareBooking(data: BookingInput, lockedPrice?: BookingPrice) {
  const productIds = [...new Set(((data.customerProductIds as string[] | undefined)?.length ? data.customerProductIds as string[] : data.customerProductId ? [String(data.customerProductId)] : []))];
  const input = { ...data, customerProductIds: productIds.length ? productIds : undefined, customerProductId: productIds[0] } as BookingInput & BookingPriceInput;
  const quoted = await quoteBooking(input.serviceId as string, input, input.source === 'CUSTOMER_APP');
  const bookingPrice = lockedPrice ?? quoted.bookingPrice;
  if (!lockedPrice && input.expectedTotal !== undefined && input.expectedTotal !== bookingPrice.total) throw new ConflictError('Service price changed. Please review the latest price.', 'PRICE_CHANGED');
  if (productIds.length) {
    const products = await CustomerProductModel.find({ _id: { $in: productIds }, customerId: input.customerId });
    if (products.length !== productIds.length) throw new NotFoundError('Customer appliance not found');
    const allowed = quoted.service.applicableProductTypeIds;
    if (allowed.length && products.some(product => !allowed.some(id => id.equals(product.productTypeId)))) throw new ConflictError('Appliance does not match this service', 'PRODUCT_MISMATCH');
  }
  if (Boolean(input.scheduledDate) !== Boolean(input.scheduledSlot)) throw new ConflictError('Choose both date and time slot', 'SCHEDULE_REQUIRED');
  return { ...quoted, bookingPrice, data: input };
}

/**
 * How sure we are of the map pin. Older apps send only the pin itself, which
 * the customer placed; a PIN code centre is never more than a rough idea.
 */
function describePlace<T extends BookingInput['addressSnapshot']>(address: T): T {
  const { geo, geoSource, geoAccuracy, ...rest } = address as T & Partial<IServiceRequest['addressSnapshot']>;
  if (!geo) return { ...rest, ...(geoSource ? { geoSource } : {}) } as T;
  const source = geoSource && geoSource !== 'NONE' ? geoSource : 'MAP_PIN';
  const accuracy = source === 'PINCODE' ? 'APPROXIMATE' : geoAccuracy ?? (source === 'GEOCODED' ? 'APPROXIMATE' : 'EXACT');
  return { ...rest, geo, geoSource: source, geoAccuracy: accuracy } as unknown as T;
}

export interface CreateBookingOptions {
  /** Online checkout: the price the customer already paid. */
  lockedPrice?: BookingPrice;
  prepayment?: NonNullable<IServiceRequest['prepayment']>;
}

export async function createServiceRequest(rawData: BookingInput, actor: AccessTokenPayload, options: CreateBookingOptions = {}) {
  const attempt = rawData.source === 'CUSTOMER_APP' && typeof rawData.bookingAttemptId === 'string'
    ? { customerId: rawData.customerId, bookingAttemptId: rawData.bookingAttemptId }
    : null;
  if (attempt) {
    const existing = await ServiceRequestModel.findOne(attempt);
    if (existing) return existing;
  }
  const { service, branch, bookingPrice, data } = await prepareBooking(rawData, options.lockedPrice);
  if (data.source === 'CUSTOMER_APP') {
    if (options.prepayment) {
      data.paymentMode = 'ONLINE';
      data.prepayment = options.prepayment;
    } else {
      if (bookingPrice.prepayable && !(await getCheckoutSettings()).payAfterService) throw new ConflictError('Please pay online to confirm this booking', 'PAYMENT_REQUIRED');
      data.paymentMode = 'AFTER_SERVICE';
      delete data.prepayment;
    }
  } else {
    delete data.prepayment;
  }

  const number = await getNextNumber('SERVICE_REQUEST', branch?._id.toString());
  const dueAt = branch
    ? addBusinessMinutes(new Date(), service?.slaMinutes ?? 1440, branch)
    : addBusinessMinutes(new Date(), service?.slaMinutes ?? 1440, null);

  const window = await visitWindow(data.scheduledDate as Date | undefined, data.scheduledSlot as string | undefined);
  const session = await mongoose.startSession();
  let sr!: InstanceType<typeof ServiceRequestModel>;
  let created = false;
  try { await session.withTransaction(async () => {
  created = false;
  if (attempt) {
    const existing = await ServiceRequestModel.findOne(attempt).session(session);
    if (existing) {
      sr = existing;
      return;
    }
  }
  if (branch && data.scheduledDate && data.scheduledSlot) await assertSlotAvailable(branch._id.toString(), data.scheduledDate as Date, data.scheduledSlot as string, undefined, session);
  [sr] = await ServiceRequestModel.create([{
    ...data,
    ...window,
    addressSnapshot: describePlace(data.addressSnapshot),
    bookingAttemptId: attempt?.bookingAttemptId,
    bookingPrice,
    number,
    branchId: branch?._id,
    status: branch ? 'ASSIGNED_TO_BRANCH' : 'NEEDS_MANUAL_BRANCH_ASSIGNMENT',
    sla: { dueAt },
    createdBy: actor.sub,
  }], { session });
  created = true;
  }); } catch (error) {
    if (attempt) {
      const existing = await ServiceRequestModel.findOne(attempt);
      if (existing) return existing;
    }
    throw error;
  } finally { await session.endSession(); }
  if (!created) return sr;

  await backInQueue(sr.id, 'NEW');
  const followUps = await Promise.allSettled([logActivity({
    entityType: 'SERVICE_REQUEST',
    entityId: sr._id.toString(),
    user: actor,
    action: 'CREATED',
    module: 'service-requests',
    reason: branch ? 'Request received and routed to service branch' : 'Request received; branch assignment pending',
    sourceApp: sourceOf(actor.role),
  }), trigger('SERVICE_REQUEST_CREATED', {
    recipient: { customerId: data.customerId as string },
    variables: { serviceRequestId: sr._id.toString(), number, serviceName: service.name, symptoms: sr.symptoms, notes: sr.notes, scheduledDate: sr.scheduledDate?.toISOString(), scheduledSlot: sr.scheduledSlot },
  })]);
  for (const result of followUps) {
    if (result.status === 'rejected') console.error('Booking follow-up failed', sr.id, result.reason);
  }

  return sr;
}

export async function deleteServiceRequest(id: string, actor: AccessTokenPayload) {
  const sr = await ServiceRequestModel.findByIdAndDelete(id);
  if (!sr) throw new NotFoundError('Service request not found');

  await logActivity({
    entityType: 'SERVICE_REQUEST',
    entityId: id,
    user: actor,
    action: 'DELETED',
    module: 'service-requests',
    reason: 'Manual deletion via admin panel',
  });
}

interface StatusChangeMeta {
  reason?: string;
  geo?: { lat: number; lng: number };
  /** Skip the customer message — for in-between steps the system walks through on its own. */
  quiet?: boolean;
  /**
   * The server moving the job to match an estimate someone was already
   * allowed to create/share/approve (estimateSync.ts). The move must exist in
   * the status matrix; the actor's role is not checked.
   */
  system?: boolean;
  /**
   * The office doing a field step for the technician (officeStatus.service.ts
   * checks who may). The matrix still applies, only not its list of field roles.
   */
  office?: boolean;
  source?: ChangeSource;
}
function assertNotBeforeScheduledDate(sr: Pick<IServiceRequest, 'scheduledDate' | 'number'>, toStatus: ServiceRequestStatus, actorRole: string): void {
  if (toStatus !== 'TECHNICIAN_EN_ROUTE') return;
  if (!sr.scheduledDate) return;
  if (TERMINAL_ROLES_WITH_BYPASS.includes(actorRole)) return;

  const today = new Date();

  const scheduledDay = new Date(sr.scheduledDate);


  if (indiaDay(scheduledDay) > indiaDay(today)) {
    throw new ConflictError(
      `${sr.number} is scheduled for ${scheduledDay.toLocaleDateString('en-IN')}, not today. You can start travel on the scheduled day.`,
      'JOB_NOT_YET_DUE'
    );
  }
}

const NEEDS_A_PERSON: ServiceRequestStatus[] = ['ASSIGNED_TO_TEAM', 'ASSIGNED_TO_EMPLOYEE', 'ASSIGNED_TO_VENDOR', 'OUTSOURCED'];

export async function updateStatus(id: string, toStatus: ServiceRequestStatus, actor: AccessTokenPayload, meta: StatusChangeMeta = {}, session?: ClientSession) {
  const sr = await ServiceRequestModel.findById(id).session(session ?? null);
  if (!sr) throw new NotFoundError('Service request not found');
  // These say who has the job, so they only come with a person: dispatch.service.ts.
  if (NEEDS_A_PERSON.includes(toStatus)) throw new ConflictError('Use Assign and choose who gets the job', 'ASSIGNEE_REQUIRED');

  const agreedPrice = !!sr.bookingPrice && sr.bookingPrice.mode !== 'ESTIMATE';
  // A price agreed while booking needs no inspection and estimate first.
  const startsDirectly = sr.status === 'TECHNICIAN_ARRIVED' && toStatus === 'WORK_STARTED' && agreedPrice
    && (meta.office || ['EMPLOYEE', 'TECHNICIAN', 'VENDOR_TECHNICIAN', 'ADMIN', 'SUPER_ADMIN'].includes(actor.role));
  // Follows the invoice (checked below): whoever was allowed to record the money, an admin or
  // the payment gateway, must not be stopped here, with the customer's money already taken.
  const followsInvoice = toStatus === 'PAID' || toStatus === 'PARTIALLY_PAID';
  if (!startsDirectly) assertValidTransition('SERVICE_REQUEST', sr.status, toStatus, actor.role, { system: meta.system || meta.office || followsInvoice });
  assertNotBeforeScheduledDate(sr, toStatus, actor.role);

  if (followsInvoice) {
    const invoice = await InvoiceModel.findOne({ serviceRequestId: id, status: toStatus }).session(session ?? null);
    if (!invoice || invoice.amountPaid <= 0) throw new ConflictError('Record a verified collection before marking the job paid', 'PAYMENT_REQUIRED');
  }
  if (toStatus === 'WORK_STARTED' && !agreedPrice && !isFreeRepeatVisit(sr)) {
    const approved = await EstimateModel.exists({ serviceRequestId: id, status: { $in: ['APPROVED', 'CONVERTED'] } }).session(session ?? null);
    if (!approved) throw new ConflictError('The customer must approve the repair estimate before work starts', 'ESTIMATE_APPROVAL_REQUIRED');
  }
  if (toStatus === 'SERVICE_COMPLETED') {
    await assertWorkProven(sr, session);
  }
  const fromStatus = sr.status;
  const { closeReason } = applyStatus(sr, toStatus, actor.role);
  if ((AWAITING_ACCEPT as readonly string[]).includes(fromStatus)) sr.acceptDueAt = undefined;
  await sr.save({ session });
  if (closeReason) await logSystemStep(id, toStatus, 'CLOSED', closeReason, session);
  // Inside a transaction the caller does the rest once it is committed.
  if (session) return sr;

  await afterStatusChange({ serviceRequestId: id, from: fromStatus, to: toStatus, actor, reason: meta.reason, source: meta.source, system: meta.system, quiet: meta.quiet });
  return sr;
}

/** SERVICE_COMPLETED needs the customer's OTP or signature with checklist and photos, or the office's own confirmation. */
async function assertWorkProven(sr: IServiceRequest, session?: ClientSession) {
  const visits = await ServiceVisitModel.find({ serviceRequestId: sr._id }).session(session ?? null);
  const proofs = visits.filter((v) => v.completedAt && v.completionProof).map((v) => v.completionProof!.type);
  if (proofs.includes('OFFICE_CONFIRMED')) return;
  if (!proofs.some((type) => type === 'OTP' || type === 'SIGNATURE')) throw new ConflictError('Customer completion proof is required', 'COMPLETION_PROOF_REQUIRED');
  const service = await ServiceModel.findById(sr.serviceId);
  const completedChecks = new Set(visits.flatMap(v => v.checklist ?? []));
  if (service?.mandatoryChecklist.some(item => !completedChecks.has(item))) throw new ConflictError('Complete the required checklist first', 'CHECKLIST_REQUIRED');
  if (visits.reduce((n, v) => n + v.beforeImages.length, 0) < (service?.requiredImages?.before ?? 0) || visits.reduce((n, v) => n + v.afterImages.length, 0) < (service?.requiredImages?.after ?? 0)) throw new ConflictError('Required service photos are missing', 'PHOTOS_REQUIRED');
}

export function allowedNextStatuses(currentStatus: ServiceRequestStatus): string[] {
  return getAllowedTransitions('SERVICE_REQUEST', currentStatus);
}

interface RescheduleInput {
  scheduledDate: Date;
  scheduledSlot: string;
  reason?: string;
}

// Distinct from updateStatus because it also stores the new day and time. When
// the office moves a visit nobody has set off for, only the time changes
// (officeRules.ts); everybody else follows the status matrix.
export async function rescheduleServiceRequest(id: string, input: RescheduleInput, actor: AccessTokenPayload) {
  const sr = await ServiceRequestModel.findById(id).select('+gateAccess +gateArrival');
  if (!sr) throw new NotFoundError('Service request not found');

  const fromStatus = sr.status;
  const toStatus = statusAfterMove(fromStatus, actor.role);
  sr.status = toStatus;
  const before = { scheduledDate: sr.scheduledDate, scheduledSlot: sr.scheduledSlot };
  sr.scheduledDate = input.scheduledDate;
  sr.scheduledSlot = input.scheduledSlot;
  const { slotStartAt, slotEndAt } = await visitWindow(input.scheduledDate, input.scheduledSlot);
  sr.set({ slotStartAt, slotEndAt, enRouteAt: undefined, arrivedAt: undefined });
  sr.set('gateAccess', undefined);
  sr.set('gateArrival', undefined);
  const session = await mongoose.startSession();
  try { await session.withTransaction(async () => {
    if (sr.branchId) await assertSlotAvailable(sr.branchId.toString(), input.scheduledDate, input.scheduledSlot, id, session);
    await sr.save({ session });
  }); } finally { await session.endSession(); }

  await logActivity({
    entityType: 'SERVICE_REQUEST',
    entityId: id,
    user: actor,
    action: toStatus === fromStatus ? 'VISIT_MOVED' : 'STATUS_CHANGED',
    module: 'service-requests',
    oldValue: { status: fromStatus, ...before },
    newValue: { ...(toStatus === fromStatus ? {} : { status: toStatus }), scheduledDate: input.scheduledDate, scheduledSlot: input.scheduledSlot },
    reason: input.reason,
    sourceApp: sourceOf(actor.role),
  });

  emitServiceRequestStatusChanged(id, { serviceRequestId: id, fromStatus, toStatus });
  // Customer message goes out after the reply (trigger never throws here),
  // so the technician's button doesn't wait on WhatsApp/SMS/email.
  void trigger('SERVICE_REQUEST_RESCHEDULED', {
    recipient: { customerId: sr.customerId.toString() },
    variables: { serviceRequestId: id, number: sr.number, status: 'RESCHEDULED' },
  });
  void notifyJobAssignee(id, 'JOB_RESCHEDULED', {
    date: new Date(input.scheduledDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }),
    slot: input.scheduledSlot ?? 'any time',
  }, { exceptUserId: actor.sub });

  return sr;
}

/**
 * Assigning lives in modules/dispatch, where the one set of rules is. With a
 * branch given (the Dispatch Board) the job may also be taken from whoever has it.
 */
export async function assignServiceRequest(id: string, input: AssignInput, actor: AccessTokenPayload, dispatch?: DispatchLocation) {
  return assignJob(id, input, actor, dispatch, { takeBack: !!dispatch });
}

export async function cancelServiceRequest(id: string, reason: string, actor: AccessTokenPayload, options: { notifyCustomer?: boolean; cancelledBy?: IServiceRequest['cancelledBy'] } = {}) {
  const sr = await ServiceRequestModel.findById(id).select('+gateAccess +gateArrival');
  if (!sr) throw new NotFoundError('Service request not found');

  assertValidTransition('SERVICE_REQUEST', sr.status, 'CANCELLED', actor.role);

  const fromStatus = sr.status;
  if (options.cancelledBy) sr.cancelledBy = options.cancelledBy;
  applyStatus(sr, 'CANCELLED', actor.role);
  sr.cancelReason = reason;
  sr.set('gateAccess', undefined);
  sr.set('gateArrival', undefined);
  sr.set('quitRequest', undefined);
  await sr.save();

  await logActivity({
    entityType: 'SERVICE_REQUEST',
    entityId: id,
    user: actor,
    action: 'CANCELLED',
    module: 'service-requests',
    reason,
    sourceApp: sourceOf(actor.role),
  });

  emitServiceRequestStatusChanged(id, { serviceRequestId: id, fromStatus, toStatus: 'CANCELLED' });
  // Customer and technician both hear about it, after the reply. The office
  // can skip the customer message when closing old/test jobs.
  if (options.notifyCustomer !== false) {
    void trigger('SERVICE_REQUEST_CANCELLED', {
      recipient: { customerId: sr.customerId.toString() },
      variables: { serviceRequestId: id, number: sr.number, status: 'CANCELLED' },
    });
  }
  void notifyJobAssignee(id, 'JOB_CANCELLED', { reason: reason ? `Reason: ${reason}` : '' }, { exceptUserId: actor.sub });
  return sr;
}

export { approveReopenRequest, getReopenHistory, rejectReopenRequest, reopenServiceRequest, requestReopen } from './reopen.service';

export async function getAssignmentHistory(serviceRequestId: string) {
  return AssignmentHistoryModel.find({ serviceRequestId })
    .populate('actorId', 'name')
    .sort({ timestamp: -1 });
}

// The real per-request activity feed — every logActivity() call anywhere in
// the app tagged with this SR's id (status changes, estimate/invoice
// actions, reassignments, etc.), not just the narrow assignment-only history
// above. This is what a customer/vendor actually means by "activity
// timeline": the whole story of what happened to their request.
export async function getServiceRequestActivityLog(serviceRequestId: string) {
  const logs = await ActivityLogModel.find({ entityType: 'SERVICE_REQUEST', entityId: serviceRequestId })
    .populate('userId', 'name')
    .sort({ timestamp: -1 })
    .limit(100);

  return logs.map((log) => {
    const user = log.userId as unknown as { name?: string } | undefined;
    const before = log.oldValue as { status?: unknown } | undefined;
    const after = log.newValue as { status?: unknown; system?: unknown } | undefined;
    return {
      id: log._id.toString(),
      action: log.action,
      actorName: user?.name ?? 'System',
      reason: log.reason,
      timestamp: log.timestamp.toISOString(),
      // Lets the apps say "Estimate shared" instead of a bare "Status changed".
      ...(typeof before?.status === 'string' ? { fromStatus: before.status } : {}),
      ...(typeof after?.status === 'string' ? { toStatus: after.status } : {}),
      ...(after?.system === true ? { system: true } : {}),
    };
  });
}

function hashOtp(otp: string): string {
  return crypto.createHash('sha256').update(otp).digest('hex');
}

function generateOtp(): string {
  return crypto.randomInt(100000, 999999).toString();
}

// Completion-proof OTP — docs/manish/09-vendor-app-functional-plan.md §8, distinct
// from the login OTP in auth.service.ts (this confirms work completion with the
// customer present, it never issues a session). Reuses the OTP collection/shape
// since the generate/hash/expire/attempt-limit mechanics are identical.
export async function requestCompletionOtp(serviceRequestId: string): Promise<void> {
  const sr = await ServiceRequestModel.findById(serviceRequestId);
  if (!sr) throw new NotFoundError('Service request not found');

  const customer = await CustomerModel.findById(sr.customerId);
  const mobile = customer?.contacts.find((c) => c.isPrimary)?.mobile ?? customer?.contacts[0]?.mobile;
  if (!mobile) throw new ConflictError('Customer has no registered mobile number for completion confirmation', 'NO_CUSTOMER_MOBILE');

  if (env.nodeEnv === 'production' && (!isWhatsAppEnabled() || !env.aisensy.completionOtpCampaign)) {
    throw new AppError(503, 'Completion WhatsApp delivery is not configured. Please contact the office.');
  }
  const recentOtp = await OtpModel.findOne({ mobile, purpose: 'COMPLETION', serviceRequestId, createdAt: { $gt: new Date(Date.now() - 60000) } });
  if (recentOtp) throw new AppError(429, 'Please wait a minute before requesting another completion OTP.');

  // Fixed only in development so field testing does not depend on a delivery
  // provider. Production continues to use a cryptographically random OTP.
  const otp = env.nodeEnv === 'production' ? generateOtp() : '123456';
  const otpRecord = await OtpModel.create({
    mobile,
    purpose: 'COMPLETION',
    serviceRequestId,
    otpHash: hashOtp(otp),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
  if (env.nodeEnv !== 'production') {
    console.log(`[dev] Completion OTP for job ${serviceRequestId} (${mobile}): ${otp}`);
  }

  try {
    await trigger('SERVICE_COMPLETION_OTP', { recipient: { customerId: sr.customerId.toString(), mobile }, variables: { serviceRequestId, number: sr.number, otp } }, { requireWhatsApp: env.nodeEnv === 'production' });
  } catch {
    await OtpModel.deleteOne({ _id: otpRecord._id });
    throw new AppError(503, 'Completion OTP could not be sent. Please try again.');
  }
}

export async function verifyCompletionOtp(serviceRequestId: string, otp: string): Promise<{ verified: true }> {
  const sr = await ServiceRequestModel.findById(serviceRequestId);
  if (!sr) throw new NotFoundError('Service request not found');

  const customer = await CustomerModel.findById(sr.customerId);
  const mobile = customer?.contacts.find((c) => c.isPrimary)?.mobile ?? customer?.contacts[0]?.mobile;

  const record = await OtpModel.findOne({ mobile, purpose: 'COMPLETION', serviceRequestId }).sort({ createdAt: -1 });
  if (record?.verified && record.otpHash === hashOtp(otp) && record.expiresAt > new Date() && sr.completionVerifiedAt && Date.now() - sr.completionVerifiedAt.getTime() < 600000) return { verified: true };
  if (!record || record.verified || record.expiresAt < new Date()) {
    throw new UnauthorizedError('OTP expired or not found. Please request a new one.');
  }
  if (record.attempts >= 5) {
    throw new UnauthorizedError('Too many incorrect attempts. Please request a new OTP.');
  }
  if (record.otpHash !== hashOtp(otp)) {
    record.attempts += 1;
    await record.save();
    throw new UnauthorizedError('Incorrect OTP');
  }

  record.verified = true;
  await record.save();
  await ServiceRequestModel.updateOne({ _id: serviceRequestId }, { $set: { completionVerifiedAt: new Date() } });
  return { verified: true };
}
