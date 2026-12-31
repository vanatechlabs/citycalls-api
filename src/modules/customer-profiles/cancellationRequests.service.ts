import { logActivity } from '../../lib/auditLog';
import { ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { trigger } from '../../lib/notifications';
import { isCustomerRole } from '../../lib/ownCustomerScope';
import { assertValidTransition, getAllowedTransitions } from '../../lib/statusEngine';
import { NON_OFFICE_ROLES } from '../registrations/registrations.service';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { assertOwnServiceRequestAccess, cancelServiceRequest } from '../service-requests/serviceRequests.service';
import { UserModel } from '../users/users.model';
import type { DataScope } from '../users/users.types';
import { CancellationRequestModel, ICancellationRequest } from './cancellationRequest.model';

// Asking for a cancellation, and the office's answer. Office roles that may
// cancel directly still do so with POST /service-requests/:id/cancel.

const isDuplicateKeyError = (error: unknown) => (error as { code?: number } | null)?.code === 11000;
const canBeCancelled = (jobStatus: string) => getAllowedTransitions('SERVICE_REQUEST', jobStatus).includes('CANCELLED');

async function ownJob(serviceRequestId: string, scope: DataScope, actor: AccessTokenPayload) {
  const job = await ServiceRequestModel.findById(serviceRequestId);
  if (!job) throw new NotFoundError('Service request not found');
  await assertOwnServiceRequestAccess(job, scope, actor);
  return job;
}

/** The latest request on a job, for the person who asked and for the office. */
export async function latestCancellationRequest(serviceRequestId: string, scope: DataScope, actor: AccessTokenPayload): Promise<ICancellationRequest | null> {
  await ownJob(serviceRequestId, scope, actor);
  return CancellationRequestModel.findOne({ serviceRequestId }).sort({ requestedAt: -1 });
}

/** Asking again while the first request is still open gives back that request. */
export async function requestCancellation(
  serviceRequestId: string, reason: string, scope: DataScope, actor: AccessTokenPayload,
): Promise<{ request: ICancellationRequest; created: boolean }> {
  const job = await ownJob(serviceRequestId, scope, actor);
  const open = await CancellationRequestModel.findOne({ serviceRequestId, status: 'PENDING' });
  if (open) return { request: open, created: false };
  if (job.status === 'CANCELLED') throw new ConflictError('This booking is already cancelled', 'ALREADY_CANCELLED');
  // Same rule as cancelling itself: no point asking for what nobody could approve.
  if (!canBeCancelled(job.status)) {
    throw new ConflictError('This booking can no longer be cancelled because the work is already done. Please call us instead.', 'CANCEL_NOT_ALLOWED');
  }

  let request: ICancellationRequest;
  try {
    request = await CancellationRequestModel.create({ serviceRequestId, reason, requestedBy: actor.sub, requestedByRole: actor.role });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    return { request: await CancellationRequestModel.findOne({ serviceRequestId, status: 'PENDING' }).orFail(), created: false };
  }
  await logActivity({
    entityType: 'SERVICE_REQUEST', entityId: serviceRequestId, user: actor, action: 'CANCELLATION_REQUESTED', module: 'service-requests', reason,
    newValue: { cancellationRequestId: String(request._id) },
  });

  const office = await UserModel.find({
    status: 'ACTIVE', $or: [{ role: { $in: ['ADMIN', 'SUPER_ADMIN'] } }, ...(job.branchId ? [{ role: 'BRANCH_MANAGER', branchId: job.branchId }] : [])],
  }).select('_id').lean();
  for (const person of office) {
    await trigger('CANCELLATION_REQUESTED', { recipient: { userId: String(person._id) }, variables: { serviceRequestId, number: job.number, reason } });
  }
  return { request, created: true };
}

/** Whether this role could cancel the job itself; never the customer or field staff. */
export function mayCancel(jobStatus: string, role: AccessTokenPayload['role']): boolean {
  if (NON_OFFICE_ROLES.includes(role)) return false;
  try {
    assertValidTransition('SERVICE_REQUEST', jobStatus, 'CANCELLED', role);
    return true;
  } catch {
    return false;
  }
}

/** Office roles that answer requests, also once the job itself can't be cancelled any more. */
export const CANCELLATION_DECIDERS = ['SUPER_ADMIN', 'ADMIN', 'BRANCH_MANAGER'];

export type CancellationDecision = 'APPROVE' | 'REJECT';

export async function decideCancellation(
  serviceRequestId: string, decision: CancellationDecision, note: string, scope: DataScope, actor: AccessTokenPayload,
): Promise<ICancellationRequest> {
  if (!CANCELLATION_DECIDERS.includes(actor.role)) throw new ForbiddenError('Only an admin or the branch manager can answer a cancellation request');
  const job = await ownJob(serviceRequestId, scope, actor);
  const open = await CancellationRequestModel.findOne({ serviceRequestId, status: 'PENDING' });
  if (!open) {
    const last = await CancellationRequestModel.findOne({ serviceRequestId }).sort({ requestedAt: -1 });
    if (!last) throw new NotFoundError('Nobody has asked to cancel this booking');
    throw new ConflictError(`This request was already ${last.status === 'APPROVED' ? 'approved' : 'turned down'}`, 'ALREADY_DECIDED');
  }
  if (decision === 'APPROVE') assertValidTransition('SERVICE_REQUEST', job.status, 'CANCELLED', actor.role);

  // Taking the request off PENDING decides who wins when two people answer at
  // once: only one of them gets it.
  const decided = await CancellationRequestModel.findOneAndUpdate(
    { _id: open._id, status: 'PENDING' },
    { $set: { status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', reviewedBy: actor.sub, reviewedAt: new Date(), decisionNote: note } },
    { new: true },
  );
  if (!decided) throw new ConflictError('Someone else has just answered this request. Refresh to see their answer.', 'ALREADY_DECIDED');

  if (decision === 'APPROVE') {
    try {
      await cancelServiceRequest(serviceRequestId, `${open.reason} (approved by the office: ${note})`, actor, { cancelledBy: 'CUSTOMER' });
    } catch (error) {
      // The job moved on meanwhile (say, the work was finished): the request
      // waits again instead of saying "approved" on a job that still runs.
      await CancellationRequestModel.updateOne({ _id: open._id, status: 'APPROVED' }, { $set: { status: 'PENDING' }, $unset: { reviewedBy: 1, reviewedAt: 1, decisionNote: 1 } });
      throw error;
    }
  }
  await logActivity({
    entityType: 'SERVICE_REQUEST', entityId: serviceRequestId, user: actor,
    action: decision === 'APPROVE' ? 'CANCELLATION_APPROVED' : 'CANCELLATION_REJECTED', module: 'service-requests', reason: note,
    newValue: { cancellationRequestId: String(open._id) },
  });
  // An approved one is announced by the cancellation itself.
  if (decision === 'REJECT') {
    void trigger('CANCELLATION_REJECTED', {
      recipient: isCustomerRole(open.requestedByRole) ? { customerId: String(job.customerId) } : { userId: String(open.requestedBy) },
      variables: { serviceRequestId, number: job.number, reason: note },
    });
  }
  return decided;
}

/** A job cancelled directly settles the request open on it, or it would wait in the queue for ever. */
export async function settleOpenRequest(serviceRequestId: string, jobStatus: string): Promise<void> {
  if (jobStatus !== 'CANCELLED') return;
  await CancellationRequestModel.updateOne(
    { serviceRequestId, status: 'PENDING' },
    { $set: { status: 'APPROVED', reviewedAt: new Date(), decisionNote: 'This booking was cancelled' } },
  );
}
