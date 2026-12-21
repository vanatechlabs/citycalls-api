import { Types } from 'mongoose';
import { ServiceRequestModel } from '../modules/service-requests/serviceRequests.model';
import { AssignmentHistoryModel } from '../modules/service-requests/assignmentHistory.model';
import { UserModel } from '../modules/users/users.model';
import { trigger } from './notifications';
import { AccessTokenPayload } from './jwt';
import { cachedAcceptMinutes, refreshVendorAppConfigCache } from '../modules/vendor-app/vendorAppConfig';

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
