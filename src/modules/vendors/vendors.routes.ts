import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import {
  createVendorSchema,
  updateVendorSchema,
  blacklistVendorSchema,
  listVendorsQuerySchema,
  createVendorTechnicianSchema,
  inviteVendorTechnicianSchema,
  updateVendorTechnicianSchema,
} from './vendors.validation';
import { paperReview } from '../onboarding/partner.validation';
import * as ctrl from './vendors.controller';

const router = Router();

router.get('/vendor-technicians/me', authMiddleware, requirePermission('vendors', 'view'), ctrl.getOwnVendorTechnicianHandler);
router.get('/vendors', authMiddleware, requirePermission('vendors', 'view'), validate(listVendorsQuerySchema, 'query'), ctrl.listVendorsHandler);
router.get('/vendors/performance', authMiddleware, requirePermission('vendors', 'view'), ctrl.vendorPerformanceHandler);
router.get('/vendors/:id', authMiddleware, requirePermission('vendors', 'view'), ctrl.getVendorHandler);
router.post('/vendors', authMiddleware, requirePermission('vendors', 'create'), validate(createVendorSchema), ctrl.createVendorHandler);
router.patch('/vendors/:id', authMiddleware, requirePermission('vendors', 'edit'), validate(updateVendorSchema), ctrl.updateVendorHandler);
router.patch(
  '/vendors/:id/blacklist',
  authMiddleware,
  requirePermission('vendors', 'edit'),
  validate(blacklistVendorSchema),
  ctrl.setBlacklistHandler
);
router.delete('/vendors/:id', authMiddleware, requirePermission('vendors', 'edit'), ctrl.deleteVendorHandler);
router.get('/vendors/:id/technicians', authMiddleware, requirePermission('vendors', 'view'), ctrl.listVendorTechniciansHandler);
router.post(
  '/vendors/:id/technicians',
  authMiddleware,
  requirePermission('vendors', 'edit'),
  validate(createVendorTechnicianSchema),
  ctrl.createVendorTechnicianHandler
);
router.post(
  '/vendors/:id/technicians/invite',
  authMiddleware,
  requirePermission('vendors', 'edit'),
  validate(inviteVendorTechnicianSchema),
  ctrl.inviteVendorTechnicianHandler
);
router.patch(
  '/vendors/:id/technicians/:technicianId',
  authMiddleware,
  requirePermission('vendors', 'edit'),
  validate(updateVendorTechnicianSchema),
  ctrl.updateVendorTechnicianHandler
);
router.patch('/vendors/:id/technicians/:technicianId/papers', authMiddleware, requirePermission('vendors', 'edit'), validate(paperReview), ctrl.reviewTechnicianPaperHandler);

export default router;
