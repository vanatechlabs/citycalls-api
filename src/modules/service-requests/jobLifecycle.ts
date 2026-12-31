import { ClientSession } from 'mongoose';
import { AccessTokenPayload } from '../../lib/jwt';
import { recordAssigneeDecision } from '../../lib/jobAcceptance';
import { notifyJobAssignee } from '../../lib/jobNotifications';
import { trigger } from '../../lib/notifications';
import { isCustomerRole } from '../../lib/ownCustomerScope';
import { isFieldRole } from '../../lib/ownFieldScope';
import { emitServiceRequestStatusChanged } from '../../realtime';
import { ActivityLogModel } from '../audit/activityLog.model';
import { followJobStatusSafely } from '../customer-profiles/callBridge.service';
import { AWAITING_ACCEPT } from '../dispatch/acceptWindow';
import { isFreeRepeatVisit } from '../finance/freeVisit';
import { IServiceRequest, ServiceRequestModel, ServiceRequestStatus } from './serviceRequests.model';

// What goes with every status change of a job, whichever way it comes in: the
// CRM, the field app (also its offline batch), the customer app or the system.

export const CHANGE_SOURCES = ['CRM', 'VENDOR_APP', 'CUSTOMER_APP', 'SYSTEM'] as const;
export type ChangeSource = (typeof CHANGE_SOURCES)[number];

export const sourceOf = (role: string): ChangeSource => (isFieldRole(role) || role === 'OUTSOURCED_PARTNER' ? 'VENDOR_APP' : isCustomerRole(role) ? 'CUSTOMER_APP' : 'CRM');

/** On whose wish a job is called off, going by who pressed the button. */
export const whoCancelled = (role: string): NonNullable<IServiceRequest['cancelledBy']> => ({ CUSTOMER_APP: 'CUSTOMER', VENDOR_APP: 'PARTNER', CRM: 'OFFICE', SYSTEM: 'OFFICE' } as const)[sourceOf(role)];

const CLOSE_REASONS = {
  PAID: 'Paid in full, so the job is closed. The happy call is tracked separately.',
  FREE_VISIT: 'Free repeat visit: nothing to pay, so the job is closed.',
};

/** A paid job, or a finished free visit, has nothing left to wait for. */
function closesAtOnce(job: Pick<IServiceRequest, 'isReopen' | 'billing'>, to: ServiceRequestStatus): string | null {
  if (to === 'PAID') return CLOSE_REASONS.PAID;
  return to === 'PAYMENT_PENDING' && isFreeRepeatVisit(job) ? CLOSE_REASONS.FREE_VISIT : null;
}

/** Sets the status and the moment that belongs to it. The caller saves. */
export function applyStatus(job: IServiceRequest, to: ServiceRequestStatus, by: string, now = new Date()): { closeReason: string | null } {
  const closeReason = closesAtOnce(job, to);
  job.status = closeReason ? 'CLOSED' : to;
  if (to === 'ACCEPTED') job.acceptedAt = now;
  if (to === 'TECHNICIAN_EN_ROUTE') {
    job.enRouteAt = now;
    // A second trip (the customer was out the first time) has not arrived yet.
    job.arrivedAt = undefined;
  }
  if (to === 'TECHNICIAN_ARRIVED') job.arrivedAt = now;
  if (to === 'WORK_STARTED') job.workStartedAt ??= now;
  if (to === 'SERVICE_COMPLETED') job.completedAt = now;
  if (job.status === 'CLOSED') job.closedAt = now;
  if (to === 'CANCELLED') {
    job.cancelledAt = now;
    job.cancelledBy ??= whoCancelled(by);
  }
  return { closeReason };
}

/** The history line for a step the system takes by itself; written with the change, so it can't go missing. */
export async function logSystemStep(serviceRequestId: string, from: string, to: string, reason: string, session?: ClientSession) {
  await ActivityLogModel.create([{
    entityType: 'SERVICE_REQUEST', entityId: serviceRequestId, userRole: 'SYSTEM', action: 'STATUS_CHANGED', module: 'service-requests',
    oldValue: { status: from }, newValue: { status: to, system: true }, reason, sourceApp: 'SYSTEM',
  }], { session });
}

export interface StatusChange {
  serviceRequestId: string;
  from: ServiceRequestStatus;
  /** What was asked for; the job may already be one step further (paid → closed). */
  to: ServiceRequestStatus;
  actor: AccessTokenPayload;
  reason?: string;
  source?: ChangeSource;
  /** The server matching the job to an estimate. */
  system?: boolean;
  /** No customer message for in-between steps. */
  quiet?: boolean;
}

/** Everything that follows once the new status is saved. Safe to call without waiting. */
export async function afterStatusChange({ serviceRequestId, from, to, actor, reason, source, system, quiet }: StatusChange): Promise<void> {
  emitServiceRequestStatusChanged(serviceRequestId, { serviceRequestId, fromStatus: from, toStatus: to });
  await ActivityLogModel.create({
    entityType: 'SERVICE_REQUEST', entityId: serviceRequestId, userId: actor.sub, userRole: actor.role,
    action: 'STATUS_CHANGED', module: 'service-requests',
    oldValue: { status: from },
    // `system` marks automatic steps (estimate sync), whose note is for staff.
    newValue: { status: to, ...(system ? { system: true } : {}) },
    reason, sourceApp: source ?? (system ? 'SYSTEM' : sourceOf(actor.role)),
  });
  await recordAssigneeDecision(serviceRequestId, from, to, actor, reason);
  if (to === 'REASSIGNMENT_REQUIRED') await backInQueue(serviceRequestId, (AWAITING_ACCEPT as readonly string[]).includes(from) ? 'REJECTED' : 'GIVEN_BACK');
  if (to === 'SERVICE_COMPLETED') await openHappyCall(serviceRequestId);

  const job = await ServiceRequestModel.findById(serviceRequestId).select('customerId number status').lean();
  if (!job) return;
  // A free visit closes here: "please pay" would be wrong.
  const nothingToPay = to === 'PAYMENT_PENDING' && job.status === 'CLOSED';
  // Messages go out after the reply (trigger never throws), so nobody's button waits on WhatsApp.
  if (!quiet && !nothingToPay) void trigger(`SERVICE_REQUEST_${to}`, { recipient: { customerId: String(job.customerId) }, variables: { serviceRequestId, number: job.number, status: to } });
  if (from === 'CUSTOMER_CONFIRMATION_PENDING' && isCustomerRole(actor.role)) void notifyJobAssignee(serviceRequestId, 'JOB_CUSTOMER_CONFIRMED');
}

/** Puts a job nobody has back into the automatic queue; a problem there never undoes the status change. */
export async function backInQueue(serviceRequestId: string, because: 'NEW' | 'REJECTED' | 'NOT_ACCEPTED' | 'GIVEN_BACK' | 'REOPENED'): Promise<void> {
  const { queueJob } = await import('../dispatch/dispatchQueue.service');
  await queueJob(serviceRequestId, because).catch((error) => console.error('[dispatch] could not queue the job', serviceRequestId, error));
}

async function openHappyCall(serviceRequestId: string) {
  const { scheduleHappyCall } = await import('../follow-up/happyCalls.service');
  await scheduleHappyCall(serviceRequestId).catch((error) => console.error('[happy-call] could not create the call', serviceRequestId, error));
}

/**
 * Closes jobs that are paid but still wait for a happy call: the old way of
 * working, before the call got a life of its own. The calls are left as they are.
 */
export async function closePaidJobs(): Promise<number> {
  const waiting = await ServiceRequestModel.find({ status: { $in: ['PAID', 'FOLLOW_UP_PENDING', 'HAPPY_CALL_PENDING'] } }).select('status completedAt closedAt updatedAt').lean();
  let closed = 0;
  for (const job of waiting) {
    const session = await ServiceRequestModel.startSession();
    try {
      await session.withTransaction(async () => {
        const result = await ServiceRequestModel.updateOne({ _id: job._id, status: job.status }, { $set: { status: 'CLOSED', closedAt: job.closedAt ?? job.updatedAt ?? new Date() } }, { session, timestamps: false });
        if (!result.modifiedCount) return;
        await logSystemStep(String(job._id), job.status, 'CLOSED', CLOSE_REASONS.PAID, session);
        closed += 1;
      });
    } finally { await session.endSession(); }
    await followJobStatusSafely(String(job._id));
  }
  return closed;
}
