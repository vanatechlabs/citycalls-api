import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { indiaDay } from '../../lib/indiaDate';
import { isCustomerRole } from '../../lib/ownCustomerScope';
import { logActivity } from '../../lib/auditLog';
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '../../lib/errors';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import { trigger } from '../../lib/notifications';
import { emitGateAccessChanged } from '../../realtime';
import { UserModel } from '../users/users.model';
import { ServiceRequestModel } from './serviceRequests.model';
import { assertOwnServiceRequestAccess } from './serviceRequests.service';

export const gateAccessRouter = Router();
const path = '/service-requests/:id/gate-access';
const access = [authMiddleware, requirePermission('serviceRequests', 'view')];
const preArrivalStatuses = new Set([
  'ASSIGNED_TO_VENDOR', 'ACCEPTED', 'APPOINTMENT_SCHEDULED',
  'TECHNICIAN_EN_ROUTE', 'TECHNICIAN_ARRIVED', 'RESCHEDULED',
]);
const invite = z.object({
  visitVersion: z.string().datetime(),
  society: z.string().trim().min(1).max(100),
  tower: z.string().trim().max(50).optional(),
  flat: z.string().trim().min(1).max(30),
  inviteCode: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit Mygate invite code'),
});
const arrival = z.object({ arrival: z.enum(['AT_GATE', 'BLOCKED']) });

async function getScopedJob(req: ScopedRequest) {
  if (!req.user || !req.scope) throw new UnauthorizedError();
  const id = paramAsString(req.params.id);
  if (!/^[a-f0-9]{24}$/i.test(id)) throw new NotFoundError('Service request not found');
  const job = await ServiceRequestModel.findById(id).select('+gateAccess +gateArrival');
  if (!job) throw new NotFoundError('Service request not found');
  await assertOwnServiceRequestAccess(job, isCustomerRole(req.user.role) ? 'OWN' : req.scope, req.user);
  return { job, user: req.user };
}

function canShare(job: Awaited<ReturnType<typeof getScopedJob>>['job']) {
  return job.assigneeType === 'VENDOR' && !!job.vendorTechnicianUserId
    && !!job.scheduledDate && !!job.scheduledSlot
    && preArrivalStatuses.has(job.status) && indiaDay(job.scheduledDate) >= indiaDay(new Date());
}

function canReportArrival(job: Awaited<ReturnType<typeof getScopedJob>>['job']) {
  return canShare(job) && !!job.scheduledDate && indiaDay(job.scheduledDate) === indiaDay(new Date());
}

type ScopedJob = Awaited<ReturnType<typeof getScopedJob>>['job'];
type VisitBound = { technicianUserId?: { toString(): string }; scheduledDate?: Date; scheduledSlot?: string };

// An invite or arrival report belongs to one visit: this technician, on this
// day and slot. A reschedule or technician change makes it stale.
function forCurrentVisit<T extends VisitBound>(job: ScopedJob, record: T | undefined): T | undefined {
  if (!record || !canShare(job) || record.technicianUserId?.toString() !== job.vendorTechnicianUserId?.toString()
    || record.scheduledDate?.getTime() !== job.scheduledDate?.getTime()
    || record.scheduledSlot !== job.scheduledSlot) return undefined;
  return record;
}

const currentInvite = (job: ScopedJob) => forCurrentVisit(job, job.gateAccess);
const currentArrival = (job: ScopedJob) => forCurrentVisit(job, job.gateArrival);

gateAccessRouter.get(path, ...access, async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try {
    const { job, user } = await getScopedJob(req);
    const eligible = canShare(job);
    const record = currentInvite(job);
    const arrival = currentArrival(job);
    const technician = eligible ? await UserModel.findById(job.vendorTechnicianUserId).select('name').lean() : null;
    const customer = isCustomerRole(user.role);
    res.set('Cache-Control', 'private, no-store');
    sendSuccess(res, {
      eligible,
      technicianName: technician?.name ?? null,
      visitVersion: eligible ? job.updatedAt.toISOString() : undefined,
      visitDay: job.scheduledDate ? indiaDay(job.scheduledDate) : undefined,
      scheduledSlot: job.scheduledSlot,
      status: record ? 'INVITE_SHARED' : 'NO_INVITE',
      society: record?.society,
      tower: record?.tower,
      flat: record?.flat,
      canReportArrival: user.role === 'VENDOR_TECHNICIAN' && canReportArrival(job),
      arrival: arrival?.state,
      arrivalAt: arrival?.reportedAt,
      inviteCode: customer || user.sub === job.vendorTechnicianUserId?.toString() ? record?.inviteCode : undefined,
    });
  } catch (error) { next(error); }
});

gateAccessRouter.put(path, ...access, validate(invite), async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try {
    const { job, user } = await getScopedJob(req);
    if (!isCustomerRole(user.role)) throw new ForbiddenError('Only the resident can share a gate invite');
    if (!canShare(job)) throw new ConflictError('A scheduled vendor technician is required to share an invite');
    const { visitVersion, ...details } = req.body as z.infer<typeof invite>;
    if (visitVersion !== job.updatedAt.toISOString()) {
      throw new ConflictError('The visit changed. Refresh before sharing the invite');
    }
    const result = await ServiceRequestModel.updateOne(
      { _id: job.id, updatedAt: job.updatedAt },
      {
        $set: {
          gateAccess: {
            ...details,
            sharedAt: new Date(),
            technicianUserId: job.vendorTechnicianUserId,
            scheduledDate: job.scheduledDate,
            scheduledSlot: job.scheduledSlot,
          },
        },
      },
    );
    if (!result.matchedCount) throw new ConflictError('The visit changed. Refresh before sharing the invite');
    await logActivity({ entityType: 'SERVICE_REQUEST', entityId: job.id, user, action: 'GATE_INVITE_SHARED', module: 'service-requests' });
    emitGateAccessChanged(job.id);
    sendSuccess(res, null, 'Invite shared');
    void trigger('GATE_INVITE_SHARED', {
      recipient: { userId: job.vendorTechnicianUserId?.toString() },
      variables: { serviceRequestId: job.id, number: job.number },
    });
  } catch (error) { next(error); }
});

gateAccessRouter.delete(path, ...access, async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try {
    const { job, user } = await getScopedJob(req);
    if (!isCustomerRole(user.role)) throw new ForbiddenError('Only the resident can remove a gate invite');
    const result = await ServiceRequestModel.updateOne(
      { _id: job.id, updatedAt: job.updatedAt },
      { $unset: { gateAccess: 1 } },
    );
    if (!result.matchedCount) throw new ConflictError('The visit changed. Refresh before removing the invite');
    await logActivity({ entityType: 'SERVICE_REQUEST', entityId: job.id, user, action: 'GATE_INVITE_REMOVED', module: 'service-requests' });
    emitGateAccessChanged(job.id);
    sendSuccess(res, null, 'Invite removed');
  } catch (error) { next(error); }
});

gateAccessRouter.patch(path, ...access, validate(arrival), async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try {
    const { job, user } = await getScopedJob(req);
    if (user.role !== 'VENDOR_TECHNICIAN' || user.sub !== job.vendorTechnicianUserId?.toString()) throw new ForbiddenError();
    if (!canReportArrival(job)) {
      throw new ConflictError('You can report gate arrival on the appointment day');
    }
    const previous = currentArrival(job)?.state;
    const result = await ServiceRequestModel.updateOne(
      { _id: job.id, updatedAt: job.updatedAt },
      {
        $set: {
          gateArrival: {
            state: req.body.arrival,
            reportedAt: new Date(),
            technicianUserId: job.vendorTechnicianUserId,
            scheduledDate: job.scheduledDate,
            scheduledSlot: job.scheduledSlot,
          },
        },
      },
    );
    if (!result.matchedCount) throw new ConflictError('The visit changed. Refresh before updating arrival');
    await logActivity({ entityType: 'SERVICE_REQUEST', entityId: job.id, user, action: 'GATE_ARRIVAL_REPORTED', module: 'service-requests', newValue: { arrival: req.body.arrival } });
    emitGateAccessChanged(job.id);
    sendSuccess(res, null, 'Gate arrival updated');
    // Tell the resident once per state change: at the gate (so they can
    // approve the entry in Mygate if the guard calls) or blocked.
    if (req.body.arrival !== previous) {
      void trigger(req.body.arrival === 'BLOCKED' ? 'GATE_ENTRY_BLOCKED' : 'GATE_TECHNICIAN_AT_GATE', {
        recipient: { customerId: job.customerId.toString() },
        variables: { serviceRequestId: job.id, number: job.number },
      });
    }
  } catch (error) { next(error); }
});
