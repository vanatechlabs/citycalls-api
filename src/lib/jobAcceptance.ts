import { Types } from 'mongoose';
import { ServiceRequestModel } from '../modules/service-requests/serviceRequests.model';
import { AssignmentHistoryModel } from '../modules/service-requests/assignmentHistory.model';
import { UserModel } from '../modules/users/users.model';
import { trigger } from './notifications';
import { AccessTokenPayload } from './jwt';
import { ConflictError, ForbiddenError, NotFoundError } from './errors';
import { logActivity } from './auditLog';
import { cachedAcceptMinutes, refreshVendorAppConfigCache } from '../modules/vendor-app/vendorAppConfig';
import { assertValidTransition, OFFICE_TAKEBACK_STATUSES } from './statusEngine';
import { emitServiceRequestStatusChanged } from '../realtime';

// A technician / vendor has a short window to accept a new job. Past it the
// job goes back to the office (REASSIGNMENT_REQUIRED) and dispatch is told,
// so a missed alert never leaves a customer waiting.

/**
 * Minutes a field assignee has to accept: the office's value from Vendor App
 * settings, else env JOB_ACCEPT_MINUTES, else 15.
 */
export function acceptWindowMinutes(): number {
  const fromOffice = cachedAcceptMinutes();
  if (fromOffice && fromOffice >= 1) return Math.min(fromOffice, 24 * 60);
  const n = Number(process.env.JOB_ACCEPT_MINUTES);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 24 * 60) : 15;
}

/** Statuses that still wait for the field assignee's answer. */
export const AWAITING_ACCEPT = ['ASSIGNED_TO_EMPLOYEE', 'ASSIGNED_TO_VENDOR'] as const;

export function acceptDueFrom(now = new Date()): Date {
  return new Date(now.getTime() + acceptWindowMinutes() * 60_000);
}

/** Preset reasons the app offers; anything else is stored as typed. */
export const REJECT_REASONS = ['BUSY', 'TOO_FAR', 'NO_SKILL', 'NO_PARTS', 'PERSONAL', 'OTHER'] as const;

async function officeRecipients(branchId?: Types.ObjectId | null) {
  return branchId
    ? UserModel.find({ $or: [{ branchId, role: 'BRANCH_MANAGER' }, { role: { $in: ['ADMIN', 'SUPER_ADMIN'] } }], status: 'ACTIVE' }).select('_id')
    : UserModel.find({ role: { $in: ['ADMIN', 'SUPER_ADMIN'] }, status: 'ACTIVE' }).select('_id');
}

/**
 * After a field assignee answered (accepted or rejected): history row, and on
 * a rejection the office is alerted with the reason.
 */
export async function recordAssigneeDecision(
  serviceRequestId: string,
  fromStatus: string,
  toStatus: string,
  actor: AccessTokenPayload,
  reason?: string,
): Promise<void> {
  if (!(AWAITING_ACCEPT as readonly string[]).includes(fromStatus)) return;
  const sr = await ServiceRequestModel.findById(serviceRequestId);
  if (!sr) return;
  const rejected = toStatus === 'REASSIGNMENT_REQUIRED';
  if (!rejected && toStatus !== 'ACCEPTED') return;
  await AssignmentHistoryModel.create({
    serviceRequestId,
    fromAssigneeType: sr.assigneeType,
    fromAssigneeId: sr.assigneeId,
    toAssigneeType: sr.assigneeType,
    toAssigneeId: sr.assigneeId,
    action: rejected ? 'REJECTED' : 'ACCEPTED',
    reason,
    actorId: actor.sub,
    actorRole: actor.role,
    method: 'MANUAL',
  }).catch(error => console.error('[jobAcceptance] history failed', error));
  if (!rejected) return;
  sr.set('rejection', { reason: reason ?? 'Rejected', at: new Date(), byUserId: actor.sub });
  await sr.save();
  for (const r of await officeRecipients(sr.branchId)) {
    await trigger('JOB_REJECTED', {
      recipient: { userId: r._id.toString() },
      variables: { serviceRequestId, number: sr.number, reason: reason ?? 'No reason given' },
    });
  }
}

/** Jobs nobody accepted in time go back to the office. */
export async function runAcceptDeadlineCheck(now = new Date()): Promise<{ expired: number }> {
  const overdue = await ServiceRequestModel.find({
    status: { $in: AWAITING_ACCEPT },
    acceptDueAt: { $lt: now },
  });
  let expired = 0;
  for (const sr of overdue) {
    const fromStatus = sr.status;
    const res = await ServiceRequestModel.updateOne(
      { _id: sr._id, status: fromStatus, acceptDueAt: sr.get('acceptDueAt') },
      {
        $set: {
          status: 'REASSIGNMENT_REQUIRED',
          isEscalated: true,
          escalationReason: 'NOT_ACCEPTED',
          rejection: { reason: 'Not accepted in time', at: now },
        },
        $unset: { acceptDueAt: 1, vendorTechnicianUserId: 1 },
      },
    );
    if (!res.modifiedCount) continue;
    expired++;
    await AssignmentHistoryModel.create({
      serviceRequestId: sr._id,
      fromAssigneeType: sr.assigneeType,
      fromAssigneeId: sr.assigneeId,
      toAssigneeType: sr.assigneeType,
      toAssigneeId: sr.assigneeId,
      action: 'ESCALATED',
      reason: 'Not accepted in time (automatic)',
      // System action: attributed to whoever created the booking, flagged by method.
      actorId: sr.createdBy,
      actorRole: 'ADMIN',
      method: 'RULE_ENGINE',
    }).catch(error => console.error('[jobAcceptance] history failed', error));
    for (const r of await officeRecipients(sr.branchId)) {
      await trigger('JOB_NOT_ACCEPTED', {
        recipient: { userId: r._id.toString() },
        variables: { serviceRequestId: sr._id.toString(), number: sr.number, minutes: String(acceptWindowMinutes()) },
      });
    }
  }
  if (expired) console.log(`[acceptDeadline] ${expired} job(s) back to dispatch`);
  return { expired };
}

export function startAcceptDeadlineInterval(intervalMs = 60_000): NodeJS.Timeout {
  void refreshVendorAppConfigCache().catch(() => undefined);
  const timer = setInterval(() => {
    refreshVendorAppConfigCache().catch(() => undefined);
    runAcceptDeadlineCheck().catch(err => console.error('[acceptDeadline] failed', err));
  }, intervalMs);
  timer.unref();
  return timer;
}

/** Open statuses a field assignee may ask to be taken off (after accepting). */
const QUITTABLE = [
  'ACCEPTED', 'APPOINTMENT_SCHEDULED', 'RESCHEDULED', 'CUSTOMER_UNAVAILABLE', 'TECHNICIAN_EN_ROUTE', 'TECHNICIAN_ARRIVED',
  'INSPECTION_STARTED', 'INSPECTION_COMPLETED', 'ESTIMATE_PENDING', 'ESTIMATE_SHARED', 'AWAITING_CUSTOMER_APPROVAL',
  'ESTIMATE_APPROVED', 'ESTIMATE_REJECTED', 'PARTS_PENDING', 'WORK_STARTED', 'WORK_IN_PROGRESS', 'ON_HOLD',
  'SERVICE_COMPLETED', 'CUSTOMER_CONFIRMATION_PENDING', 'PAYMENT_PENDING', 'REASSIGNMENT_REQUIRED',
];

/**
 * "Quit job" from the field app, for a job already accepted. The status
 * matrix gives field staff no way to drop such a job themselves, so the job
 * is flagged and the office (branch manager, admins) is told the reason; they
 * close or reassign it from the job page. A job not yet accepted is turned
 * down with Reject instead. The caller must already be checked as the job's
 * assignee.
 */
export async function requestJobQuit(serviceRequestId: string, reason: string, actor: AccessTokenPayload & { name?: string }) {
  const sr = await ServiceRequestModel.findById(serviceRequestId);
  if (!sr) throw new NotFoundError('Job not found');
  if ((AWAITING_ACCEPT as readonly string[]).includes(sr.status)) {
    throw new ConflictError('You have not accepted this job yet. Use Reject instead.', 'USE_REJECT');
  }
  if (!QUITTABLE.includes(sr.status)) {
    throw new ConflictError('This job is already finished or closed.', 'JOB_NOT_OPEN');
  }
  const already = sr.quitRequest?.byUserId?.toString() === actor.sub;
  sr.set('quitRequest', { reason, at: new Date(), byUserId: actor.sub });
  await sr.save();
  await logActivity({
    entityType: 'SERVICE_REQUEST', entityId: serviceRequestId, user: actor,
    action: 'QUIT_REQUESTED', module: 'service-requests', reason,
  });
  // Told once; asking again only updates the reason on the job.
  if (!already) {
    const who = (await UserModel.findById(actor.sub).select('name').lean())?.name ?? 'The technician';
    for (const r of await officeRecipients(sr.branchId)) {
      await trigger('JOB_QUIT_REQUESTED', {
        recipient: { userId: r._id.toString() },
        variables: { serviceRequestId, number: sr.number, reason, name: who },
      });
    }
  }
  return { quitRequest: sr.quitRequest, alreadyAsked: already };
}

/** Who may answer a technician's "take this job back". */
export const QUIT_DECIDERS = ['SUPER_ADMIN', 'ADMIN', 'BRANCH_MANAGER'];

/**
 * The office answers a quit request. RELEASE takes the job off the
 * technician (status REASSIGNMENT_REQUIRED, so it moves to their history and
 * the office reassigns it); KEEP leaves it with them. Either way the
 * technician is told. A job whose work is already done can't be released:
 * collect the payment or close it instead.
 */
export async function decideJobQuit(serviceRequestId: string, decision: 'RELEASE' | 'KEEP', note: string | undefined, actor: AccessTokenPayload) {
  if (!QUIT_DECIDERS.includes(actor.role)) throw new ForbiddenError('Only an admin or the branch manager can answer this');
  const sr = await ServiceRequestModel.findById(serviceRequestId);
  if (!sr) throw new NotFoundError('Job not found');
  if (actor.role === 'BRANCH_MANAGER' && sr.branchId?.toString() !== actor.branchId) throw new NotFoundError('Job not found');
  const ask = sr.quitRequest;
  if (!ask?.at) throw new ConflictError('The technician has not asked to drop this job.', 'NO_QUIT_REQUEST');
  const technicianId = ask.byUserId?.toString();
  const officeNote = note?.trim();

  if (decision === 'KEEP') {
    await ServiceRequestModel.updateOne({ _id: sr._id }, { $unset: { quitRequest: 1 } });
    await logActivity({
      entityType: 'SERVICE_REQUEST', entityId: serviceRequestId, user: actor,
      action: 'QUIT_DECLINED', module: 'service-requests', reason: officeNote,
    });
    if (technicianId) {
      void trigger('JOB_QUIT_DECLINED', {
        recipient: { userId: technicianId },
        variables: { serviceRequestId, number: sr.number, note: officeNote ? `Office: ${officeNote}` : 'Please carry on with it.' },
      });
    }
    return { decision, status: sr.status };
  }

  const fromStatus = sr.status;
  if (fromStatus !== 'REASSIGNMENT_REQUIRED') {
    if (!(OFFICE_TAKEBACK_STATUSES as readonly string[]).includes(fromStatus)) {
      throw new ConflictError('The work on this job is already done. Collect the payment or close the job instead.', 'WORK_FINISHED');
    }
    assertValidTransition('SERVICE_REQUEST', fromStatus, 'REASSIGNMENT_REQUIRED', actor.role);
  }
  const res = await ServiceRequestModel.updateOne(
    { _id: sr._id, status: fromStatus },
    {
      $set: { status: 'REASSIGNMENT_REQUIRED', rejection: { reason: `Technician quit: ${ask.reason}`, at: new Date(), byUserId: ask.byUserId } },
      $unset: { quitRequest: 1, vendorTechnicianUserId: 1, gateAccess: 1, gateArrival: 1, acceptDueAt: 1 },
    },
  );
  if (!res.matchedCount) throw new ConflictError('This job just changed. Refresh and try again.', 'JOB_CHANGED');
  await AssignmentHistoryModel.create({
    serviceRequestId,
    fromAssigneeType: sr.assigneeType,
    fromAssigneeId: sr.assigneeId,
    toAssigneeType: sr.assigneeType,
    toAssigneeId: sr.assigneeId,
    action: 'REJECTED',
    reason: `Quit approved: ${ask.reason}`,
    actorId: actor.sub,
    actorRole: actor.role,
    method: 'MANUAL',
  }).catch(error => console.error('[jobAcceptance] history failed', error));
  await logActivity({
    entityType: 'SERVICE_REQUEST', entityId: serviceRequestId, user: actor,
    action: 'QUIT_APPROVED', module: 'service-requests', reason: officeNote ?? ask.reason,
    oldValue: { status: fromStatus }, newValue: { status: 'REASSIGNMENT_REQUIRED' },
  });
  if (fromStatus !== 'REASSIGNMENT_REQUIRED') {
    emitServiceRequestStatusChanged(serviceRequestId, { serviceRequestId, fromStatus, toStatus: 'REASSIGNMENT_REQUIRED' });
  }
  if (technicianId) {
    void trigger('JOB_QUIT_APPROVED', {
      recipient: { userId: technicianId },
      variables: { serviceRequestId, number: sr.number, note: officeNote ? `Office: ${officeNote}` : '' },
    });
  }
  return { decision, status: 'REASSIGNMENT_REQUIRED' };
}
