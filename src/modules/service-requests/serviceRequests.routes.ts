import { z } from 'zod';
import { allocateVendorTechnician } from './vendorAllocation.service';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { UnauthorizedError } from '../../lib/errors';
import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { optionalPermission, requirePermission } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import {
  createServiceRequestSchema,
  bookingQuoteSchema,
  changeStatusSchema,
  assignSchema,
  reassignSchema,
  dispatchSchema,
  cancelSchema,
  reopenSchema,
  rescheduleSchema,
  submitFeedbackSchema,
  verifyCompletionOtpSchema,
  locationPingSchema,
  listServiceRequestsQuerySchema,
} from './serviceRequests.validation';
import * as ctrl from './serviceRequests.controller';
import { gateAccessRouter } from './gateAccess.routes';

const router = Router();
router.use(gateAccessRouter);

router.patch('/service-requests/:id/vendor-technician', authMiddleware, requirePermission('vendors', 'view'), validate(z.object({ technicianUserId: z.string().regex(/^[a-f0-9]{24}$/i).nullable(), reason: z.string().trim().max(500).optional() })), async (req: ScopedRequest, res, next) => { try { if (!req.user) throw new UnauthorizedError(); sendSuccess(res, await allocateVendorTechnician(paramAsString(req.params.id), req.body.technicianUserId, req.user, req.body.reason), 'Technician allocated'); } catch (error) { next(error); } });
router.get('/service-requests', authMiddleware, requirePermission('serviceRequests', 'view'), validate(listServiceRequestsQuerySchema, 'query'), ctrl.listServiceRequestsHandler);
router.get('/service-requests/:id', authMiddleware, requirePermission('serviceRequests', 'view'), ctrl.getServiceRequestHandler);
router.post('/service-requests/quote', authMiddleware, requirePermission('catalog', 'view'), validate(bookingQuoteSchema), ctrl.bookingQuoteHandler);
router.post('/service-requests', authMiddleware, optionalPermission('serviceRequests', 'create'), validate(createServiceRequestSchema), ctrl.createServiceRequestHandler);
router.patch('/service-requests/:id/status', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(changeStatusSchema), ctrl.changeStatusHandler);
router.patch('/service-requests/:id/reschedule', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(rescheduleSchema), ctrl.rescheduleHandler);
router.delete('/service-requests/:id', authMiddleware, requirePermission('serviceRequests', 'edit'), ctrl.deleteServiceRequestHandler);
router.post('/service-requests/:id/assign', authMiddleware, requirePermission('serviceRequests', 'assign'), validate(assignSchema), ctrl.assignHandler);
router.post('/service-requests/:id/reassign', authMiddleware, requirePermission('serviceRequests', 'assign'), validate(reassignSchema), ctrl.reassignHandler);
router.post('/service-requests/:id/dispatch', authMiddleware, requirePermission('serviceRequests', 'assign'), validate(dispatchSchema), ctrl.dispatchHandler);
router.get('/service-requests/:id/assignment-candidates', authMiddleware, requirePermission('serviceRequests', 'assign'), ctrl.assignmentCandidatesHandler);
router.get('/service-requests/:id/assignment-history', authMiddleware, requirePermission('serviceRequests', 'view'), ctrl.assignmentHistoryHandler);
router.get('/service-requests/:id/activity-log', authMiddleware, requirePermission('serviceRequests', 'view'), ctrl.activityLogHandler);
router.post('/service-requests/:id/cancel', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(cancelSchema), ctrl.cancelHandler);
router.post('/service-requests/:id/reopen', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(reopenSchema), ctrl.reopenHandler);
router.post('/service-requests/:id/feedback', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(submitFeedbackSchema), ctrl.submitFeedbackHandler);
router.get('/service-requests/:id/reopen-history', authMiddleware, requirePermission('serviceRequests', 'view'), ctrl.reopenHistoryHandler);
router.post('/service-requests/:id/completion-otp/request', authMiddleware, requirePermission('serviceRequests', 'edit'), ctrl.requestCompletionOtpHandler);
router.post('/service-requests/:id/completion-otp/verify', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(verifyCompletionOtpSchema), ctrl.verifyCompletionOtpHandler);
router.post('/service-requests/:id/location-ping', authMiddleware, requirePermission('serviceRequests', 'edit'), validate(locationPingSchema), ctrl.locationPingHandler);

export default router;
