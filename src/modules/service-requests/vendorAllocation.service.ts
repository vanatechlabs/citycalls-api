import { ServiceRequestModel } from './serviceRequests.model';
import { VendorTechnicianModel } from '../vendors/vendors.model';
import { UserModel } from '../users/users.model';
import { AccessTokenPayload } from '../../lib/jwt';
import { NotFoundError, ForbiddenError, ConflictError } from '../../lib/errors';
import { logActivity } from '../../lib/auditLog';
import { emitGateAccessChanged, emitServiceRequestAssigned } from '../../realtime';
import { trigger } from '../../lib/notifications';
import { notifyUsers } from '../../lib/jobNotifications';
import { AWAITING_ACCEPT, acceptDueFor } from '../dispatch/acceptWindow';
import { checkPerson } from '../dispatch/candidates';
import { getDispatchSettings } from '../dispatch/dispatchSettings';
import { IneligibleAssigneeError } from '../dispatch/eligibility';
import { AssignmentHistoryModel } from './assignmentHistory.model';

export async function allocateVendorTechnician(jobId: string, technicianUserId: string | null, actor: AccessTokenPayload, reason?: string) {
  const job = await ServiceRequestModel.findById(jobId).select('+gateAccess +gateArrival');
  if (!job || job.assigneeType !== 'VENDOR' || !job.assigneeId) throw new NotFoundError('Vendor job not found');
  const privileged = ['ADMIN', 'SUPER_ADMIN'].includes(actor.role);
  if (!privileged && (!['VENDOR_OWNER', 'VENDOR_MANAGER'].includes(actor.role) || actor.vendorId !== job.assigneeId.toString())) throw new ForbiddenError('Only this vendor’s owner/manager can allocate the job');
  if (['SERVICE_COMPLETED', 'CUSTOMER_CONFIRMATION_PENDING', 'PAYMENT_PENDING', 'PARTIALLY_PAID', 'PAID', 'CLOSED', 'CANCELLED'].includes(job.status)) throw new ConflictError('Completed jobs cannot be reallocated', 'JOB_NOT_ALLOCATABLE');
  if (job.vendorTechnicianUserId && !reason?.trim() && ['TECHNICIAN_EN_ROUTE', 'TECHNICIAN_ARRIVED', 'INSPECTION_STARTED', 'WORK_STARTED', 'WORK_IN_PROGRESS'].includes(job.status)) throw new ConflictError('Give a reason before changing a technician on an active visit', 'REASSIGN_REASON_REQUIRED');
  if (technicianUserId) {
    const [membership, user] = await Promise.all([
      VendorTechnicianModel.exists({ userId: technicianUserId, vendorId: job.assigneeId, active: true }),
      UserModel.exists({ _id: technicianUserId, vendorId: job.assigneeId, role: 'VENDOR_TECHNICIAN', status: 'ACTIVE' }),
    ]);
    if (!membership || !user) throw new ConflictError('Choose an active technician belonging to this vendor', 'INVALID_TECHNICIAN');
  }
  const previous = job.vendorTechnicianUserId;
  if ((previous?.toString() ?? null) === technicianUserId) {
    return ServiceRequestModel.findById(jobId).orFail();
  }
  // The same rules as everywhere. Full or off that day is the company's own
  // call to make; work somebody isn't allowed to do is not.
  if (technicianUserId) {
    const chosen = { assigneeType: 'VENDOR' as const, assigneeId: job.assigneeId.toString(), technicianUserId };
    const { candidate } = await checkPerson(job.toObject(), chosen);
    const refused = candidate.blockers.filter((blocker) => blocker.hard);
    if (refused.length) throw new IneligibleAssigneeError(candidate.name, refused, chosen);
  }
  const now = new Date();
  const waitsForAnswer = !!technicianUserId && (AWAITING_ACCEPT as readonly string[]).includes(job.status);
  const updated = await ServiceRequestModel.findOneAndUpdate(
    { _id: jobId, updatedAt: job.updatedAt },
    {
      // Handing a still-unanswered job to a technician gives them a fresh
      // accept window (lib/jobAcceptance), not the vendor's leftover minutes.
      $set: {
        vendorTechnicianUserId: technicianUserId,
        ...(waitsForAnswer ? { assignedAt: now, acceptDueAt: acceptDueFor(job, (await getDispatchSettings()).workingHours, now) } : {}),
      },
      // The previous technician's position is nobody's business any more.
      $unset: { gateAccess: 1, gateArrival: 1, lastLocation: 1 },
    },
    { new: true },
  );
  if (!updated) throw new ConflictError('Assignment changed. Refresh and try again');
  await AssignmentHistoryModel.create({
    serviceRequestId: jobId,
    fromAssigneeType: 'VENDOR', fromAssigneeId: job.assigneeId, fromTechnicianUserId: previous,
    toAssigneeType: 'VENDOR', toAssigneeId: job.assigneeId, toTechnicianUserId: technicianUserId ?? undefined,
    action: previous ? 'REASSIGNED' : 'ASSIGNED', reason, actorId: actor.sub, actorRole: actor.role, method: 'MANUAL', mode: 'MANUAL',
    timestamp: now, statusBefore: job.status, statusAfter: job.status,
  }).catch((error) => console.error('[allocation] history failed', error));
  await logActivity({ entityType: 'SERVICE_REQUEST', entityId: jobId, user: actor, action: 'TECHNICIAN_ALLOCATED', module: 'service-requests', oldValue: { technicianUserId: previous }, newValue: { technicianUserId }, reason });
  emitServiceRequestAssigned(jobId, {
    serviceRequestId: jobId, assigneeType: 'VENDOR', assigneeId: job.assigneeId.toString(),
  });
  emitGateAccessChanged(jobId);
  // A Mygate invite names one visitor: the resident must revoke it in Mygate
  // and share a fresh one for the new technician.
  if (job.gateAccess) {
    void trigger('GATE_INVITE_CLEARED', {
      recipient: { customerId: job.customerId.toString() },
      variables: { serviceRequestId: jobId, number: job.number },
    });
  }
  if (technicianUserId) await trigger('SERVICE_REQUEST_ASSIGNED', { recipient: { userId: technicianUserId }, variables: { serviceRequestId: jobId } });
  if (previous) await notifyUsers([previous.toString()], 'JOB_QUIT_APPROVED', { serviceRequestId: jobId, number: job.number, note: 'It has been given to someone else.' });
  return updated;
}
