import { isCustomerRole } from '../../lib/ownCustomerScope';
import { Response, NextFunction } from 'express';
import * as srService from './serviceRequests.service';
import * as happyCallsService from '../follow-up/happyCalls.service';
import * as customerService from '../customers/customers.service';
import { rankAssignmentCandidates } from '../../lib/assignmentEngine';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { ForbiddenError, UnauthorizedError, InvalidTransitionError, NotFoundError } from '../../lib/errors';
import { ServiceRequestStatus } from './serviceRequests.model';
import { isFieldRole, ownServiceRequestIds } from '../../lib/ownFieldScope';
import { decideJobQuit, requestJobQuit } from '../../lib/jobAcceptance';
import { AssignInput, assignJob, DispatchLocation, officeJob, reassignJob } from '../dispatch/dispatch.service';
import { sourceOf } from './jobLifecycle';
import { officeStatus, OfficeStatusInput } from './officeStatus.service';
import type { ReopenInput } from './reopen.service';
import { getTracking, LocationPoint, recordLocation } from './tracking.service';

export async function listServiceRequestsHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const { items, meta } = await srService.listServiceRequests(req.query as never, req.scope, req.user);
    sendSuccess(res, items, 'Service requests fetched successfully', meta);
  } catch (err) {
    next(err);
  }
}

export async function getServiceRequestHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const sr = await srService.getServiceRequest(paramAsString(req.params.id));
    await srService.assertOwnServiceRequestAccess(sr, req.scope, req.user);
    sendSuccess(res, sr, 'Service request fetched successfully');
  } catch (err) {
    next(err);
  }
}

// Per docs/rohit/05-customer-app-screen-list.md "Feedback" — deliberately
// reuses getServiceRequest + assertOwnServiceRequestAccess (the same
// ownership check as the read path) rather than a new check, so this can
// never be called against someone else's request.
export async function submitFeedbackHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    const sr = await srService.getServiceRequest(id);
    await srService.assertOwnServiceRequestAccess(sr, req.scope, req.user);
    const { rating, remarks } = req.body as { rating: number; remarks?: string };
    const result = await happyCallsService.submitCustomerFeedback(id, rating, remarks);
    sendSuccess(res, result, 'Feedback submitted successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function bookingQuoteHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const { bookingPrice } = await srService.quoteBooking(req.body.serviceId, req.body, true);
    sendSuccess(res, bookingPrice, 'Booking price calculated');
  } catch (error) { next(error); }
}

export async function createServiceRequestHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const body = { ...req.body };
    if (!req.scope || isCustomerRole(req.user.role)) {
      if (body.source !== 'CUSTOMER_APP') {
        throw new ForbiddenError(`Role ${req.user.role} lacks permission for serviceRequests.create`);
      }
      const ownCustomer = await customerService.findOrCreateOwnCustomer(req.user.sub);
      const requestedCustomerId = body.customerId?.toString();
      if (requestedCustomerId && requestedCustomerId !== ownCustomer.id) {
        throw new ForbiddenError('Customer app bookings can only be created for the signed-in user');
      }
      body.customerId = ownCustomer.id;
    }
    const sr = await srService.createServiceRequest(body, req.user);
    sendSuccess(res, sr, 'Service request created successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function deleteServiceRequestHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    const sr = await srService.getServiceRequest(id);
    await srService.assertOwnServiceRequestAccess(sr, req.scope, req.user);
    await srService.deleteServiceRequest(id, req.user);
    sendSuccess(res, null, 'Service request deleted successfully');
  } catch (err) {
    next(err);
  }
}
export async function changeStatusHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    const existing = await srService.getServiceRequest(id);
    await srService.assertOwnServiceRequestAccess(existing, req.scope, req.user);
    const { toStatus, reason, geo } = req.body as { toStatus: ServiceRequestStatus; reason?: string; geo?: { lat: number; lng: number } };
    try {
      const sr = await srService.updateStatus(id, toStatus, req.user, { reason, geo });
      sendSuccess(res, sr, 'Service request status updated successfully');
    } catch (err) {
      if (err instanceof InvalidTransitionError) {
        const sr = await srService.getServiceRequest(id);
        res.status(409).json({
          success: false,
          message: err.message,
          data: { currentStatus: sr.status, allowedTransitions: srService.allowedNextStatuses(sr.status) },
          errors: err.errors,
        });
        return;
      }
      throw err;
    }
  } catch (err) {
    next(err);
  }
}

export async function rescheduleHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    const existing = await srService.getServiceRequest(id);
    await srService.assertOwnServiceRequestAccess(existing, req.scope, req.user);
    const { scheduledDate, scheduledSlot, reason } = req.body as { scheduledDate: Date; scheduledSlot: string; reason?: string };
    try {
      const sr = await srService.rescheduleServiceRequest(id, { scheduledDate, scheduledSlot, reason }, req.user);
      sendSuccess(res, sr, 'Service request rescheduled successfully');
    } catch (err) {
      if (err instanceof InvalidTransitionError) {
        res.status(409).json({
          success: false,
          message: err.message,
          data: { currentStatus: existing.status, allowedTransitions: srService.allowedNextStatuses(existing.status) },
          errors: err.errors,
        });
        return;
      }
      throw err;
    }
  } catch (err) {
    next(err);
  }
}

type AssignBody = Omit<AssignInput, 'method'> & DispatchLocation & { method?: string };

/** The choice in a request. A person pressed the button, so it never counts as automatic. */
function readChoice({ branchId, subBranchId, method, ...choice }: AssignBody): [AssignInput, DispatchLocation] {
  return [{ ...choice, method: method === 'BYPASS' ? 'BYPASS' : 'MANUAL' }, { branchId, subBranchId }];
}

export async function assignHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await officeJob(id, req.scope, req.user);
    const [choice, location] = readChoice(req.body);
    sendSuccess(res, await assignJob(id, choice, req.user, location), 'Service request assigned successfully');
  } catch (err) {
    next(err);
  }
}

export async function reassignHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await officeJob(id, req.scope, req.user);
    const [choice, location] = readChoice(req.body);
    sendSuccess(res, await reassignJob(id, choice, req.user, location), 'Service request reassigned successfully');
  } catch (err) {
    next(err);
  }
}

export async function dispatchHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await officeJob(id, req.scope, req.user);
    const [choice, location] = readChoice(req.body);
    const sr = await srService.assignServiceRequest(id, { ...choice, reason: choice.reason || (choice.override ? undefined : 'Assigned via Dispatch Board') }, req.user, location);
    sendSuccess(res, sr, 'Service request dispatched');
  } catch (error) { next(error); }
}

export async function quitJobHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    if (!isFieldRole(req.user.role)) throw new ForbiddenError('Only the technician on the job can ask to quit it');
    const id = paramAsString(req.params.id);
    // Only the job's own assignee, whatever scope the role has (404 otherwise).
    const own = await ownServiceRequestIds(req.user);
    if (!own.some((jobId) => jobId.toString() === id)) throw new NotFoundError('Job not found');
    const { reason } = req.body as { reason: string };
    const result = await requestJobQuit(id, reason, req.user);
    sendSuccess(res, result, result.alreadyAsked ? 'The office already has your request; reason updated.' : 'Sent to the office. They will take the job back.');
  } catch (err) {
    next(err);
  }
}

/** The office answers a technician's "take this job back": RELEASE or KEEP. */
export async function quitDecisionHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { decision, note } = req.body as { decision: 'RELEASE' | 'KEEP'; note?: string };
    const result = await decideJobQuit(paramAsString(req.params.id), decision, note, req.user);
    sendSuccess(res, result, decision === 'RELEASE' ? 'Job taken back. Assign it to someone else.' : 'The job stays with the technician.');
  } catch (err) {
    next(err);
  }
}

export async function cancelHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    const existing = await srService.getServiceRequest(id);
    await srService.assertOwnServiceRequestAccess(existing, req.scope, req.user);
    const { reason, notifyCustomer, cancelledBy } = req.body as { reason: string; notifyCustomer?: boolean; cancelledBy?: 'CUSTOMER' | 'PARTNER' | 'OFFICE' };
    // Only the office may say on whose wish it was; for anyone else it is their own.
    const sr = await srService.cancelServiceRequest(id, reason, req.user, { notifyCustomer, ...(sourceOf(req.user.role) === 'CRM' ? { cancelledBy } : {}) });
    sendSuccess(res, sr, 'Service request cancelled successfully');
  } catch (err) {
    next(err);
  }
}

const CUSTOMER_ROLES = ['CUSTOMER', 'BUSINESS_CUSTOMER'];

// CUSTOMER-initiated reopens go through review (requestReopen) rather than
// applying immediately — CALL_EXECUTIVE/ADMIN/SUPER_ADMIN (who this route is
// also gated for, per REOPEN_ROLES) still apply directly, since they're
// already exercising judgment in the moment. See serviceRequests.service.ts.
export async function reopenHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    const existing = await srService.getServiceRequest(id);
    await srService.assertOwnServiceRequestAccess(existing, req.scope, req.user);
    if (CUSTOMER_ROLES.includes(req.user.role)) {
      const { reason } = req.body as { reason: string };
      const result = await srService.requestReopen(id, reason, req.user);
      sendSuccess(res, result, 'Reopen request submitted for review', null, 201);
    } else {
      const result = await srService.reopenServiceRequest(id, req.body as ReopenInput, req.user);
      sendSuccess(res, result, 'Service request reopened successfully', null, 201);
    }
  } catch (err) {
    next(err);
  }
}

export async function reopenHistoryHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    const sr = await srService.getServiceRequest(id);
    await srService.assertOwnServiceRequestAccess(sr, req.scope, req.user);
    const history = await srService.getReopenHistory(id);
    sendSuccess(res, history, 'Reopen history fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function assignmentHistoryHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    const sr = await srService.getServiceRequest(id);
    await srService.assertOwnServiceRequestAccess(sr, req.scope, req.user);
    const history = await srService.getAssignmentHistory(id);
    sendSuccess(res, history, 'Assignment history fetched successfully');
  } catch (err) {
    next(err);
  }
}

// The customer app's "Activity Timeline" was previously wired to
// assignment-history above, which only has entries for who-got-assigned
// events — most requests only get assigned once, so that timeline was
// effectively always empty/one-line. This is the real per-request activity
// feed (status changes, everything logActivity() already records), scoped
// and ownership-checked the same way as the rest of this file.
export async function activityLogHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    const sr = await srService.getServiceRequest(id);
    await srService.assertOwnServiceRequestAccess(sr, req.scope, req.user);
    const log = await srService.getServiceRequestActivityLog(id);
    sendSuccess(res, log, 'Activity log fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function assignmentCandidatesHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await officeJob(id, req.scope, req.user);
    const candidates = await rankAssignmentCandidates(id);
    sendSuccess(res, candidates, 'Assignment candidates ranked successfully');
  } catch (err) {
    next(err);
  }
}

export async function requestCompletionOtpHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const sr = await srService.getServiceRequest(paramAsString(req.params.id));
    await srService.assertOwnServiceRequestAccess(sr, req.scope, req.user);
    await srService.requestCompletionOtp(paramAsString(req.params.id));
    sendSuccess(res, null, 'Completion OTP sent successfully');
  } catch (err) {
    next(err);
  }
}

export async function verifyCompletionOtpHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const sr = await srService.getServiceRequest(paramAsString(req.params.id));
    await srService.assertOwnServiceRequestAccess(sr, req.scope, req.user);
    const { otp } = req.body as { otp: string };
    const result = await srService.verifyCompletionOtp(paramAsString(req.params.id), otp);
    sendSuccess(res, result, 'Completion OTP verified successfully');
  } catch (err) {
    next(err);
  }
}

export async function locationPingHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const body = req.body as LocationPoint | { points: LocationPoint[] };
    const result = await recordLocation(paramAsString(req.params.id), 'points' in body ? body.points : [body], req.scope, req.user);
    sendSuccess(res, result, 'Location ping recorded');
  } catch (err) {
    next(err);
  }
}

export async function trackingHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    sendSuccess(res, await getTracking(paramAsString(req.params.id), req.scope, req.user), 'Job tracking');
  } catch (err) {
    next(err);
  }
}

export async function officeStatusHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await srService.assertOwnServiceRequestAccess(await srService.getServiceRequest(id), req.scope, req.user);
    sendSuccess(res, await officeStatus(id, req.body as OfficeStatusInput, req.user), 'Service request status updated successfully');
  } catch (err) {
    next(err);
  }
}
