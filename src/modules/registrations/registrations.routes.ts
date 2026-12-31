import { NextFunction, Response, Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import { publicBookingRateLimit } from '../../middleware/rateLimit.middleware';
import { ForbiddenError } from '../../lib/errors';
import { officeOnly } from '../customer-profiles/requestAccess';
import * as controller from './registrations.controller';
import {
  bulkCallOwnerSchema,
  bulkDeleteRegistrationsSchema,
  bulkTransitionRegistrationsSchema,
  markRegistrationsViewedSchema,
  registrationStatsQuerySchema,
  createRegistrationSchema,
  listRegistrationsQuerySchema,
  publicCreateRegistrationSchema,
  transitionRegistrationSchema,
  updateRegistrationSchema,
} from './registrations.validation';

const router = Router();
const basePath = '/registrations';

// Calls are business records: they are closed or cancelled, not deleted. The
// admin panel has no delete button; only Super Admin can still do it here.
function requireSuperAdminToDelete(req: ScopedRequest, _res: Response, next: NextFunction): void {
  if (req.user?.role !== 'SUPER_ADMIN') {
    next(new ForbiddenError('Only Super Admin can delete calls'));
    return;
  }
  next();
}

router.get(
  basePath,
  authMiddleware,
  requirePermission('customers', 'view'),
  officeOnly,
  validate(listRegistrationsQuerySchema, 'query'),
  controller.listRegistrationsHandler
);
// Website booking form — public, strictly rate limited.
router.post(
  '/public/registrations',
  publicBookingRateLimit,
  validate(publicCreateRegistrationSchema),
  controller.createWebsiteRegistrationHandler
);

// Registered before `/:id` so these words are never read as a registration id.
router.get(
  `${basePath}/unread`,
  authMiddleware,
  requirePermission('customers', 'view'),
  officeOnly,
  controller.getUnreadRegistrationsHandler
);
router.post(
  `${basePath}/view`,
  authMiddleware,
  requirePermission('customers', 'view'),
  officeOnly,
  validate(markRegistrationsViewedSchema),
  controller.markRegistrationsViewedHandler
);
router.post(
  `${basePath}/:id/view`,
  authMiddleware,
  requirePermission('customers', 'view'),
  officeOnly,
  controller.markRegistrationViewedHandler
);
router.get(
  `${basePath}/stats`,
  authMiddleware,
  requirePermission('customers', 'view'),
  officeOnly,
  validate(registrationStatsQuerySchema, 'query'),
  controller.getRegistrationStatsHandler
);
router.get(
  `${basePath}/owners`,
  authMiddleware,
  requirePermission('customers', 'view'),
  officeOnly,
  controller.listCallOwnersHandler
);
router.post(
  `${basePath}/bulk-transition`,
  authMiddleware,
  requirePermission('customers', 'edit'),
  officeOnly,
  validate(bulkTransitionRegistrationsSchema),
  controller.bulkTransitionRegistrationsHandler
);
router.post(
  `${basePath}/bulk-owner`,
  authMiddleware,
  requirePermission('customers', 'edit'),
  officeOnly,
  validate(bulkCallOwnerSchema),
  controller.bulkCallOwnerHandler
);
router.post(
  `${basePath}/bulk-delete`,
  authMiddleware,
  requirePermission('customers', 'edit'),
  officeOnly,
  requireSuperAdminToDelete,
  validate(bulkDeleteRegistrationsSchema),
  controller.bulkDeleteRegistrationsHandler
);
router.get(
  `${basePath}/:id`,
  authMiddleware,
  requirePermission('customers', 'view'),
  officeOnly,
  controller.getRegistrationHandler
);
router.post(
  basePath,
  authMiddleware,
  requirePermission('customers', 'create'),
  officeOnly,
  validate(createRegistrationSchema),
  controller.createRegistrationHandler
);
router.patch(
  `${basePath}/:id`,
  authMiddleware,
  requirePermission('customers', 'edit'),
  officeOnly,
  validate(updateRegistrationSchema),
  controller.updateRegistrationHandler
);
router.post(
  `${basePath}/:id/transition`,
  authMiddleware,
  requirePermission('customers', 'edit'),
  officeOnly,
  validate(transitionRegistrationSchema),
  controller.transitionRegistrationHandler
);
router.delete(
  `${basePath}/:id`,
  authMiddleware,
  requirePermission('customers', 'edit'),
  officeOnly,
  requireSuperAdminToDelete,
  controller.deleteRegistrationHandler
);

export default router;
