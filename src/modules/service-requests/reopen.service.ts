import mongoose, { Types } from 'mongoose';
import { logActivity } from '../../lib/auditLog';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { trigger } from '../../lib/notifications';
import { getNextNumber } from '../../lib/numbering';
import { resolvePolicy } from '../../lib/policyResolver';
import { assertValidTransition } from '../../lib/statusEngine';
import type { BookingPrice } from '../catalog/servicePricing';
import { CustomerProductModel } from '../customers/customers.model';
import { checkPerson, ChosenPerson } from '../dispatch/candidates';
import { assignJob } from '../dispatch/dispatch.service';
import { Blocker, IneligibleAssigneeError, onlySoft } from '../dispatch/eligibility';
import { EmployeeModel } from '../employees/employees.model';
import { IReopenRecord, ReopenRecordModel } from '../follow-up/reopenRecords.model';
import { holdPayoutForReopenedJob } from '../payouts/payoutReversals';
import { UserModel } from '../users/users.model';
import { backInQueue, sourceOf } from './jobLifecycle';
import { BillingType, IServiceRequest, ServiceRequestModel, ServiceRequestStatus } from './serviceRequests.model';
import { quoteBooking } from './serviceRequests.service';

// A finished job never changes back. "Reopening" it makes a new, linked job
// for the repeat visit, with its own technician, dates and (usually no) bill.

const REOPENABLE: ServiceRequestStatus[] = ['CLOSED', 'PAID'];

export interface ReopenInput {
  reason: string;
  /** SAME: whoever did the job, if they still can. Left out: the same, or the waiting list when they can't. */
  /** LATER: make the visit and let it wait for a technician. */
  technician?: 'SAME' | 'DIFFERENT' | 'LATER';
  assigneeType?: 'EMPLOYEE' | 'VENDOR';
  assigneeId?: string;
  technicianUserId?: string;
  /** Default NO_CHARGE: no customer bill, no vendor payout. */
  billing?: BillingType;
  override?: boolean;
}

// Basic reopen per docs/06-complete-workflow-document.md Stage 11 — checks
// eligibility against the resolved policy and links the new request back to the
// original. Traces back to the ROOT of the reopen chain (a request reopened
// twice counts as reopenCount 2 against the very first original, not just its
// immediate parent) so recurring-issue reporting is accurate across multiple
// reopens of the same underlying case.
async function findRootServiceRequestId(sr: { isReopen: boolean; originalServiceRequestId?: unknown }): Promise<string> {
  let current = sr;
  let currentId = (current as { _id?: unknown })._id;
  while (current.isReopen && current.originalServiceRequestId) {
    const parent = await ServiceRequestModel.findById(current.originalServiceRequestId);
    if (!parent) break;
    currentId = parent._id;
    current = parent;
  }
  return (currentId as { toString(): string }).toString();
}

/** A price of nothing: agreed, so the technician needs no estimate, and there is nothing to collect. */
const freeVisitPrice = (): BookingPrice => ({
  mode: 'FIXED', unitPrice: 0, hours: 1, helpers: 1, quantity: 1, visitingCharge: 0, inspectionCharge: 0, serviceCharge: 0, prepayable: false,
  total: 0, subtotal: 0, taxBreakup: { cgst: 0, sgst: 0, igst: 0 }, roundOff: 0, items: [], quotedAt: new Date(),
});

/** A repeat visit the customer pays for costs what the same booking costs today. */
async function priceOfRepeat(original: IServiceRequest): Promise<BookingPrice | undefined> {
  const booked = original.bookingPrice;
  try {
    return (await quoteBooking(String(original.serviceId), { addressSnapshot: original.addressSnapshot, hours: booked?.hours, helpers: booked?.helpers, quantity: booked?.quantity, optionKey: booked?.option?.key }, false)).bookingPrice;
  } catch {
    // The service or that option is no longer sold: the price agreed last time.
    return booked;
  }
}

/** Who should go, and what speaks against them. */
async function chooseTechnician(original: IServiceRequest, input: ReopenInput): Promise<{ person: ChosenPerson; name: string; blockers: Blocker[] } | null> {
  if (input.technician === 'LATER') return null;
  let person: ChosenPerson | null = null;
  if (input.technician === 'DIFFERENT') {
    if (!input.assigneeType || !input.assigneeId) throw new ValidationError([{ field: 'assigneeId', code: 'REQUIRED', message: 'Choose who goes this time' }]);
    person = { assigneeType: input.assigneeType, assigneeId: input.assigneeId, technicianUserId: input.technicianUserId };
  } else if ((original.assigneeType === 'EMPLOYEE' || original.assigneeType === 'VENDOR') && original.assigneeId) {
    person = { assigneeType: original.assigneeType, assigneeId: String(original.assigneeId), technicianUserId: original.assigneeType === 'VENDOR' && original.vendorTechnicianUserId ? String(original.vendorTechnicianUserId) : undefined };
  }
  if (!person) {
    if (input.technician === 'SAME') throw new ConflictError('Nobody is recorded as the technician of that job. Choose someone else', 'NO_PREVIOUS_TECHNICIAN');
    return null;
  }
  // The repeat visit as it will be: same work and place, no time agreed yet.
  const visit = { ...original.toObject<IServiceRequest>(), _id: new Types.ObjectId(), scheduledDate: undefined, scheduledSlot: undefined, slotStartAt: undefined, slotEndAt: undefined };
  try {
    const { candidate } = await checkPerson(visit, person);
    return { person, name: candidate.name, blockers: candidate.blockers };
  } catch (error) {
    // They no longer exist here. Only a problem when somebody asked for them.
    if (input.technician || !(error instanceof AppError)) throw error;
    return null;
  }
}

/**
 * Shared by staff reopening a job themselves and by approving a customer's
 * request (`existingRecord` is that request). Everything is checked before
 * anything is written.
 */
async function applyReopen(original: InstanceType<typeof ServiceRequestModel>, input: ReopenInput, actor: AccessTokenPayload, existingRecord?: InstanceType<typeof ReopenRecordModel>) {
  const reason = input.reason;
  const billing: BillingType = input.billing ?? 'NO_CHARGE';
  // Sending someone the office picked needs the same right as any other assignment; asked before a job is made.
  if (input.technician === 'DIFFERENT') assertValidTransition('SERVICE_REQUEST', 'ASSIGNED_TO_BRANCH', input.assigneeType === 'VENDOR' ? 'ASSIGNED_TO_VENDOR' : 'ASSIGNED_TO_EMPLOYEE', actor.role);
  const choice = await chooseTechnician(original, input);
  if (choice?.blockers.length && input.technician && !(input.override && onlySoft(choice.blockers))) throw new IneligibleAssigneeError(choice.name, choice.blockers, choice.person);

  const policy = await resolvePolicy('REOPEN', {
    customerId: original.customerId.toString(),
    serviceId: original.serviceId.toString(),
    branchId: original.branchId?.toString(),
  });
  const windowDays = (policy.windowDays as number) ?? 90;
  const referenceDate = original.completedAt ?? original.closedAt ?? original.updatedAt;
  const withinWindow = referenceDate ? Date.now() - referenceDate.getTime() <= windowDays * 86_400_000 : false;

  // Is the linked appliance itself still under warranty? Kept on the record for the office.
  let warrantyApplied = false;
  if (original.customerProductId) {
    const product = await CustomerProductModel.findById(original.customerProductId);
    warrantyApplied = !!product?.warrantyExpiresAt && product.warrantyExpiresAt.getTime() > Date.now();
  }

  const rootId = await findRootServiceRequestId(original);
  const [number, bookingPrice] = await Promise.all([
    getNextNumber('SERVICE_REQUEST', original.branchId?.toString()),
    billing === 'NO_CHARGE' ? freeVisitPrice() : priceOfRepeat(original),
  ]);

  let newSr!: InstanceType<typeof ServiceRequestModel>;
  let reopenRecord!: InstanceType<typeof ReopenRecordModel>;
  let reopenCount = 0;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const live = await ServiceRequestModel.findOne({ _id: original._id, status: { $in: REOPENABLE } }).session(session);
      if (!live) throw new ConflictError('This job was reopened a moment ago', 'REOPEN_NOT_ALLOWED');
      reopenCount = existingRecord ? existingRecord.reopenCount : (await ReopenRecordModel.countDocuments({ originalServiceRequestId: rootId }).session(session)) + 1;
      live.status = 'REOPENED';
      await live.save({ session });

      [newSr] = await ServiceRequestModel.create([{
        number,
        customerId: original.customerId,
        customerProductId: original.customerProductId,
        customerProductIds: original.customerProductIds?.length ? original.customerProductIds : undefined,
        addressSnapshot: original.addressSnapshot,
        serviceId: original.serviceId,
        branchId: original.branchId,
        subBranchId: original.subBranchId,
        status: original.branchId ? 'ASSIGNED_TO_BRANCH' : 'NEEDS_MANUAL_BRANCH_ASSIGNMENT',
        priority: original.priority,
        source: 'REOPEN',
        symptoms: original.symptoms,
        isReopen: true,
        originalServiceRequestId: original._id,
        billing,
        reopenAttempt: reopenCount,
        bookingPrice,
        paymentMode: 'AFTER_SERVICE',
        createdBy: actor.sub,
        // The same case coming back again and again points to a defect nobody
        // solved: shown to management, never blocked (docs/06 Stage 11).
        ...(reopenCount >= 3 ? { isEscalated: true, escalationReason: `Recurring issue: reopened ${reopenCount} times` } : {}),
      }], { session });

      const settled = { newServiceRequestId: newSr._id, withinPolicyWindow: withinWindow, warrantyApplied, status: 'APPROVED', reviewedBy: actor.sub, reviewedAt: new Date() };
      if (existingRecord) {
        const saved = await ReopenRecordModel.findOneAndUpdate({ _id: existingRecord._id, status: 'PENDING' }, { $set: settled }, { new: true, session });
        if (!saved) throw new ConflictError('This reopen request has already been reviewed', 'REOPEN_REQUEST_ALREADY_REVIEWED');
        reopenRecord = saved;
      } else {
        [reopenRecord] = await ReopenRecordModel.create([{ originalServiceRequestId: rootId, requestedServiceRequestId: original._id, reason, reopenedBy: actor.sub, reopenCount, ...settled }], { session });
      }
    });
  } finally { await session.endSession(); }

  await logActivity({
    entityType: 'SERVICE_REQUEST',
    entityId: original._id.toString(),
    user: actor,
    action: 'REOPENED',
    module: 'service-requests',
    reason,
    newValue: { newServiceRequestId: newSr._id, withinPolicyWindow: withinWindow, windowDays, reopenCount, warrantyApplied, billing },
    sourceApp: sourceOf(actor.role),
  });

  // Same EMPLOYEE-only resolution as before: the person whose work it was hears about it.
  if (original.assigneeType === 'EMPLOYEE' && original.assigneeId) {
    const employee = await EmployeeModel.findById(original.assigneeId);
    if (employee) {
      await trigger('COMPLAINT_REOPENED', {
        recipient: { userId: employee.userId.toString() },
        variables: { originalServiceRequestId: original._id.toString(), newServiceRequestId: newSr._id.toString() },
      });
    }
  }

  const { assigned, note } = await sendTechnician(newSr.id, choice, input, actor);
  if (billing === 'NO_CHARGE') await holdPayoutForReopenedJob(original.id, actor).catch((error) => console.error('[reopen] could not hold the payout of', original.number, error));
  return { newServiceRequest: assigned ?? newSr, reopenRecord, withinPolicyWindow: withinWindow, warrantyApplied, reopenCount, windowDays, billing, assigned: !!assigned, ...(note ? { note } : {}) };
}

/** Gives the repeat visit to the chosen person; when that doesn't work out it waits like any other job. */
async function sendTechnician(id: string, choice: Awaited<ReturnType<typeof chooseTechnician>>, input: ReopenInput, actor: AccessTokenPayload) {
  const canGo = !!choice && (!choice.blockers.length || (!!input.technician && !!input.override));
  if (canGo) {
    try {
      const assigned = await assignJob(id, {
        ...choice.person, method: 'MANUAL', override: input.override,
        reason: input.technician === 'DIFFERENT' ? `Repeat visit, different technician: ${input.reason}` : `Repeat visit, same technician: ${input.reason}`,
        // Going back to the person who did the job is the rule, not a choice that needs the right to assign.
      }, actor, {}, { asSystem: input.technician !== 'DIFFERENT' && !choice.blockers.length });
      return { assigned };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      await backInQueue(id, 'REOPENED');
      return { note: `${error.message} The repeat visit is waiting to be assigned.` };
    }
  }
  await backInQueue(id, 'REOPENED');
  return { note: choice ? `${choice.name} can't go this time: ${choice.blockers.map((b) => b.message).join('. ')}. The repeat visit is waiting to be assigned.` : 'The repeat visit is waiting to be assigned.' };
}

/** Staff reopening a job on the spot, e.g. with the customer on the phone. */
export async function reopenServiceRequest(id: string, input: ReopenInput, actor: AccessTokenPayload) {
  const original = await ServiceRequestModel.findById(id);
  if (!original) throw new NotFoundError('Service request not found');
  if (!REOPENABLE.includes(original.status)) {
    throw new ConflictError('Only a closed or paid service request can be reopened', 'REOPEN_NOT_ALLOWED');
  }
  assertValidTransition('SERVICE_REQUEST', original.status, 'REOPENED', actor.role);
  return applyReopen(original, input, actor);
}

const REOPEN_REVIEWER_ROLES = ['CUSTOMER_SUPPORT_EXECUTIVE', 'HAPPY_CALL_EXECUTIVE'];

// CUSTOMER-initiated — does NOT touch the original SR or spawn a new one yet;
// just records a PENDING request and notifies reviewers. The CLOSED/PAID ->
// REOPENED transition only actually happens once approveReopenRequest runs.
export async function requestReopen(id: string, reason: string, actor: AccessTokenPayload) {
  const original = await ServiceRequestModel.findById(id);
  if (!original) throw new NotFoundError('Service request not found');
  if (!REOPENABLE.includes(original.status)) {
    throw new ConflictError('Only a closed or paid service request can be reopened', 'REOPEN_NOT_ALLOWED');
  }

  const rootId = await findRootServiceRequestId(original);
  const priorReopenCount = await ReopenRecordModel.countDocuments({ originalServiceRequestId: rootId, status: { $ne: 'REJECTED' } });
  const reopenCount = priorReopenCount + 1;

  const reopenRecord = await ReopenRecordModel.create({
    originalServiceRequestId: rootId,
    requestedServiceRequestId: original._id,
    reason,
    reopenedBy: actor.sub,
    withinPolicyWindow: false, // recomputed properly once approved, per applyReopen
    warrantyApplied: false,
    reopenCount,
    status: 'PENDING',
  });

  await logActivity({
    entityType: 'SERVICE_REQUEST',
    entityId: id,
    user: actor,
    action: 'REOPEN_REQUESTED',
    module: 'service-requests',
    reason,
    newValue: { reopenRequestId: reopenRecord._id.toString() },
  });

  const reviewers = original.branchId
    ? await UserModel.find({ branchId: original.branchId, role: { $in: REOPEN_REVIEWER_ROLES } })
    : await UserModel.find({ role: { $in: ['ADMIN', 'SUPER_ADMIN'] } });
  for (const reviewer of reviewers) {
    await trigger('REOPEN_REQUESTED', {
      recipient: { userId: reviewer._id.toString() },
      variables: { serviceRequestId: id, reason },
    });
  }

  return reopenRecord;
}

async function assertActorOwnsReopenReview(record: IReopenRecord, actor: AccessTokenPayload): Promise<void> {
  if (['ADMIN', 'SUPER_ADMIN'].includes(actor.role)) return;
  if (!REOPEN_REVIEWER_ROLES.includes(actor.role)) {
    throw new AppError(403, 'Only Customer Support / Happy Call staff can review reopen requests', [
      { field: 'general', code: 'FORBIDDEN', message: `Role ${actor.role} cannot review reopen requests` },
    ]);
  }
  if (actor.branchId) {
    const sr = await ServiceRequestModel.findById(record.requestedServiceRequestId).select('branchId');
    if (sr?.branchId && sr.branchId.toString() !== actor.branchId) {
      throw new NotFoundError('Reopen request not found');
    }
  }
}

/** The office agrees to a customer's request; `choice` is who goes and who pays (default: the same technician, free). */
export async function approveReopenRequest(reopenRequestId: string, actor: AccessTokenPayload, choice: Omit<ReopenInput, 'reason'> = {}) {
  const record = await ReopenRecordModel.findById(reopenRequestId);
  if (!record) throw new NotFoundError('Reopen request not found');
  if (record.status !== 'PENDING') {
    throw new ConflictError('This reopen request has already been reviewed', 'REOPEN_REQUEST_ALREADY_REVIEWED');
  }
  await assertActorOwnsReopenReview(record, actor);

  const original = await ServiceRequestModel.findById(record.requestedServiceRequestId);
  if (!original) throw new NotFoundError('Service request not found');
  if (!REOPENABLE.includes(original.status)) {
    throw new ConflictError('This service request is no longer eligible to be reopened', 'REOPEN_NOT_ALLOWED');
  }
  assertValidTransition('SERVICE_REQUEST', original.status, 'REOPENED', actor.role);

  const result = await applyReopen(original, { ...choice, reason: record.reason }, actor, record);

  await trigger('REOPEN_APPROVED', {
    recipient: { customerId: original.customerId.toString() },
    variables: { serviceRequestId: original._id.toString(), newServiceRequestId: result.newServiceRequest._id.toString() },
  });

  return result;
}

export async function rejectReopenRequest(reopenRequestId: string, rejectionReason: string, actor: AccessTokenPayload) {
  const record = await ReopenRecordModel.findById(reopenRequestId);
  if (!record) throw new NotFoundError('Reopen request not found');
  if (record.status !== 'PENDING') {
    throw new ConflictError('This reopen request has already been reviewed', 'REOPEN_REQUEST_ALREADY_REVIEWED');
  }
  await assertActorOwnsReopenReview(record, actor);

  record.status = 'REJECTED';
  record.rejectionReason = rejectionReason;
  record.reviewedBy = actor.sub as never;
  record.reviewedAt = new Date();
  await record.save();

  await logActivity({
    entityType: 'SERVICE_REQUEST',
    entityId: record.requestedServiceRequestId.toString(),
    user: actor,
    action: 'REOPEN_REJECTED',
    module: 'service-requests',
    reason: rejectionReason,
  });

  const original = await ServiceRequestModel.findById(record.requestedServiceRequestId).select('customerId');
  if (original) {
    await trigger('REOPEN_REJECTED', {
      recipient: { customerId: original.customerId.toString() },
      variables: { serviceRequestId: original._id.toString(), reason: rejectionReason },
    });
  }

  return record;
}

export async function getReopenHistory(serviceRequestId: string) {
  const sr = await ServiceRequestModel.findById(serviceRequestId);
  if (!sr) throw new NotFoundError('Service request not found');
  const rootId = await findRootServiceRequestId(sr);
  return ReopenRecordModel.find({ originalServiceRequestId: rootId })
    .populate('reopenedBy', 'name')
    .sort({ reopenedAt: 1 });
}
