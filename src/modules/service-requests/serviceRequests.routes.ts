import { z } from 'zod';
import { allocateVendorTechnician } from './vendorAllocation.service';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { UnauthorizedError } from '../../lib/errors';
import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { optionalPermission, requireOfficePermission, requirePermission } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import {
  createServiceRequestSchema,
  bookingQuoteSchema,
  changeStatusSchema,
  assignSchema,
  reassignSchema,
  dispatchSchema,
  cancelSchema,
  quitJobSchema,
  quitDecisionSchema,
  reopenSchema,
  rescheduleSchema,
  submitFeedbackSchema,
  verifyCompletionOtpSchema,
  locationPingSchema,
  officeStatusSchema,
  listServiceRequestsQuerySchema,
  bookingCheckoutSchema,
  bookingCheckoutConfirmSchema,
} from './serviceRequests.validation';
import { confirmBookingCheckout, createBookingCheckout, getBookingCheckout, listBookingCheckoutReviews, resolveBookingCheckout, retryBookingCheckout } from './bookingCheckout.service';
import { CHECKOUT_RESOLUTIONS } from './bookingCheckout.model';
import * as ctrl from './serviceRequests.controller';
import { gateAccessRouter } from './gateAccess.routes';

const router = Router();
router.use(gateAccessRouter);

router.patch('/service-requests/:id/vendor-technician', authMiddleware, requirePermission('vendors', 'view'), validate(z.object({ technicianUserId: z.string().regex(/^[a-f0-9]{24}$/i).nullable(), reason: z.string().trim().max(500).optional() })), async (req: ScopedRequest, res, next) => { try { if (!req.user) throw new UnauthorizedError(); sendSuccess(res, await allocateVendorTechnician(paramAsString(req.params.id), req.body.technicianUserId, req.user, req.body.reason), 'Technician allocated'); } catch (error) { next(error); } });
router.get('/service-requests', authMiddleware, requirePermission('serviceRequests', 'view'), validate(listServiceRequestsQuerySchema, 'query'), ctrl.listServiceRequestsHandler);
router.get('/service-requests/:id', authMiddleware, requireOfficePermission('serviceRequests', 'view'), ctrl.getServiceRequestHandler);
router.post('/service-requests/quote', authMiddleware, requirePermission('catalog', 'view'), validate(bookingQuoteSchema), ctrl.bookingQuoteHandler);
// Fixed-price bookings paid online with Razorpay before the job is created.
router.post('/service-requests/checkout', authMiddleware, validate(bookingCheckoutSchema), async (req: ScopedRequest, res, next) => { try { if (!req.user) throw new UnauthorizedError(); sendSuccess(res, await createBookingCheckout(req.body, req.user), 'Checkout created'); } catch (error) { next(error); } });
router.post('/service-requests/checkout/confirm', authMiddleware, validate(bookingCheckoutConfirmSchema), async (req: ScopedRequest, res, next) => { try { if (!req.user) throw new UnauthorizedError(); sendSuccess(res, await confirmBookingCheckout(req.body, req.user), 'Payment checked'); } catch (error) { next(error); } });
router.get('/service-requests/checkout/reviews', authMiddleware, requirePermission('finance', 'viewFinancial'), async (_req: ScopedRequest, res, next) => { try { sendSuccess(res, await listBookingCheckoutReviews(), 'Booking payments to review'); } catch (error) { next(error); } });
const checkoutOrderParam = z.object({ orderId: z.string().regex(/^order_[A-Za-z0-9]+$/) });
router.post('/service-requests/checkout/:orderId/retry', authMiddleware, requirePermission('finance', 'edit'), validate(checkoutOrderParam, 'params'), validate(z.object({ scheduledDate: z.coerce.date().optional(), scheduledSlot: z.string().trim().min(1).max(40).optional() }).refine((v) => Boolean(v.scheduledDate) === Boolean(v.scheduledSlot), { message: 'Choose both date and time slot' })), async (req: ScopedRequest, res, next) => { try { sendSuccess(res, await retryBookingCheckout(paramAsString(req.params.orderId), req.body), 'Booking retried'); } catch (error) { next(error); } });
router.post('/service-requests/checkout/:orderId/resolve', authMiddleware, requirePermission('finance', 'edit'), validate(checkoutOrderParam, 'params'), validate(z.object({ outcome: z.enum(CHECKOUT_RESOLUTIONS), note: z.string().trim().min(3).max(500) })), async (req: ScopedRequest, res, next) => { try { if (!req.user) throw new UnauthorizedError(); sendSuccess(res, await resolveBookingCheckout(paramAsString(req.params.orderId), req.user, req.body), 'Payment closed'); } catch (error) { next(error); } });
router.get('/service-requests/checkout/:orderId', authMiddleware, async (req: ScopedRequest, res, next) => { try { if (!req.user) throw new UnauthorizedError(); const orderId = paramAsString(req.params.orderId); if (!/^order_[A-Za-z0-9]+$/.test(orderId)) throw new UnauthorizedError('Unknown checkout'); sendSuccess(res, await getBookingCheckout(orderId, req.user), 'Checkout status'); } catch (error) { next(error); } });
router.post('/service-requests', authMiddleware, optionalPermission('serviceRequests', 'create'), validate(createServiceRequestSchema), ctrl.createServiceRequestHandler);
router.patch('/service-requests/:id/status', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(changeStatusSchema), ctrl.changeStatusHandler);
router.patch('/service-requests/:id/reschedule', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(rescheduleSchema), ctrl.rescheduleHandler);
router.delete('/service-requests/:id', authMiddleware, requirePermission('serviceRequests', 'edit'), ctrl.deleteServiceRequestHandler);
router.post('/service-requests/:id/assign', authMiddleware, requirePermission('serviceRequests', 'assign'), validate(assignSchema), ctrl.assignHandler);
router.post('/service-requests/:id/reassign', authMiddleware, requirePermission('serviceRequests', 'assign'), validate(reassignSchema), ctrl.reassignHandler);
router.post('/service-requests/:id/dispatch', authMiddleware, requirePermission('serviceRequests', 'assign'), validate(dispatchSchema), ctrl.dispatchHandler);
router.get('/service-requests/:id/assignment-candidates', authMiddleware, requirePermission('serviceRequests', 'assign'), ctrl.assignmentCandidatesHandler);
router.get('/service-requests/:id/assignment-history', authMiddleware, requireOfficePermission('serviceRequests', 'view'), ctrl.assignmentHistoryHandler);
router.get('/service-requests/:id/activity-log', authMiddleware, requireOfficePermission('serviceRequests', 'view'), ctrl.activityLogHandler);
router.post('/service-requests/:id/cancel', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(cancelSchema), ctrl.cancelHandler);
// Field app "Quit job": the assignee asks the office to take back a job they accepted.
router.post('/service-requests/:id/quit', authMiddleware, requirePermission('serviceRequests', 'view'), validate(quitJobSchema), ctrl.quitJobHandler);
router.post('/service-requests/:id/quit/decision', authMiddleware, requirePermission('serviceRequests', 'view'), validate(quitDecisionSchema), ctrl.quitDecisionHandler);
router.post('/service-requests/:id/reopen', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(reopenSchema), ctrl.reopenHandler);
router.post('/service-requests/:id/feedback', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(submitFeedbackSchema), ctrl.submitFeedbackHandler);
router.get('/service-requests/:id/reopen-history', authMiddleware, requireOfficePermission('serviceRequests', 'view'), ctrl.reopenHistoryHandler);
router.post('/service-requests/:id/completion-otp/request', authMiddleware, requirePermission('serviceRequests', 'edit'), ctrl.requestCompletionOtpHandler);
router.post('/service-requests/:id/completion-otp/verify', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(verifyCompletionOtpSchema), ctrl.verifyCompletionOtpHandler);
router.post('/service-requests/:id/location-ping', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(locationPingSchema), ctrl.locationPingHandler);
// Who is on the job, where they are while it is active, and its steps with times.
router.get('/service-requests/:id/tracking', authMiddleware, requireOfficePermission('serviceRequests', 'view'), ctrl.trackingHandler);
// The office marking a step for the technician (phone off, rang in…).
router.patch('/service-requests/:id/office-status', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(officeStatusSchema), ctrl.officeStatusHandler);

export default router;
