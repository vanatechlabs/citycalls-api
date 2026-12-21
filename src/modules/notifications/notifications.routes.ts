import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import { listNotificationsQuerySchema, unreadCountQuerySchema, createPushCampaignSchema, listPushCampaignsQuerySchema } from './notifications.validation';
import * as ctrl from './notifications.controller';

const router = Router();

// Self-scoped (every authenticated user reads only their own notifications) —
// no requirePermission gate needed, same pattern as /auth/sessions.
router.get('/notifications', authMiddleware, validate(listNotificationsQuerySchema, 'query'), ctrl.listMyNotificationsHandler);
router.get('/notifications/unread-count', authMiddleware, validate(unreadCountQuerySchema, 'query'), ctrl.unreadCountHandler);
router.patch('/notifications/:id/read', authMiddleware, ctrl.markReadHandler);

// Admin template management — module-permission gated.
router.get('/notification-templates', authMiddleware, requirePermission('config', 'manageSettings'), ctrl.listTemplatesHandler);
router.patch('/notification-templates/:id', authMiddleware, requirePermission('config', 'manageSettings'), ctrl.updateTemplateHandler);

// Admin push messages to the customer app, the field/vendor app, or both.
router.get('/push-campaigns/status', authMiddleware, requirePermission('marketing', 'view'), ctrl.pushStatusHandler);
router.get('/push-campaigns', authMiddleware, requirePermission('marketing', 'view'), validate(listPushCampaignsQuerySchema, 'query'), ctrl.listPushCampaignsHandler);
router.post('/push-campaigns', authMiddleware, requirePermission('marketing', 'create'), validate(createPushCampaignSchema), ctrl.createPushCampaignHandler);
router.post('/push-campaigns/:id/cancel', authMiddleware, requirePermission('marketing', 'edit'), ctrl.cancelPushCampaignHandler);

export default router;
