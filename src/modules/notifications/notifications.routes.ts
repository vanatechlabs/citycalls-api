import { Router, Response, NextFunction } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { ForbiddenError } from '../../lib/errors';
import { validate } from '../../middleware/validate.middleware';
import { listNotificationsQuerySchema, unreadCountQuerySchema, createPushCampaignSchema, listPushCampaignsQuerySchema, firebaseKeySchema, festivalAutopilotSchema, updateTemplateSchema, partnerMessageLogQuerySchema, recordIdSchema } from './notifications.validation';
import * as ctrl from './notifications.controller';

const router = Router();

// The Firebase key is a server secret: only Super Admin may set or remove it.
function requireSuperAdminOnly(req: ScopedRequest, _res: Response, next: NextFunction): void {
  if (req.user?.role !== 'SUPER_ADMIN') {
    next(new ForbiddenError('Only Super Admin can change the Firebase key'));
    return;
  }
  next();
}

// Self-scoped (every authenticated user reads only their own notifications) —
// no requirePermission gate needed, same pattern as /auth/sessions.
router.get('/notifications', authMiddleware, validate(listNotificationsQuerySchema, 'query'), ctrl.listMyNotificationsHandler);
router.get('/notifications/unread-count', authMiddleware, validate(unreadCountQuerySchema, 'query'), ctrl.unreadCountHandler);
router.patch('/notifications/:id/read', authMiddleware, ctrl.markReadHandler);

// Admin template management — module-permission gated.
router.get('/notification-templates', authMiddleware, requirePermission('config', 'manageSettings'), ctrl.listTemplatesHandler);
router.patch('/notification-templates/:id', authMiddleware, requirePermission('config', 'manageSettings'), validate(updateTemplateSchema), ctrl.updateTemplateHandler);
// WhatsApp messages about a partner's application: set up or not, the log, send again.
router.get('/notification-templates/partner-messages', authMiddleware, requirePermission('config', 'manageSettings'), ctrl.partnerMessagesHandler);
router.get('/notification-templates/partner-messages/log', authMiddleware, requirePermission('config', 'manageSettings'), validate(partnerMessageLogQuerySchema, 'query'), ctrl.partnerMessageLogHandler);
router.post('/notification-templates/partner-messages/:id/send-again', authMiddleware, requirePermission('config', 'manageSettings'), validate(recordIdSchema, 'params'), ctrl.sendPartnerMessageAgainHandler);
// Delivery reports from AiSensy. No login: every call is checked by its signature.
router.post('/webhooks/aisensy', ctrl.aisensyWebhookHandler);

// Admin push messages to the customer app, the field/vendor app, or both.
router.get('/push-campaigns/status', authMiddleware, requirePermission('marketing', 'view'), ctrl.pushStatusHandler);
// Phone pop-ups: the Firebase service-account key, uploaded from the panel.
router.get('/push-campaigns/firebase-key', authMiddleware, requirePermission('marketing', 'view'), ctrl.firebaseKeyStatusHandler);
router.put('/push-campaigns/firebase-key', authMiddleware, requireSuperAdminOnly, validate(firebaseKeySchema), ctrl.saveFirebaseKeyHandler);
router.delete('/push-campaigns/firebase-key', authMiddleware, requireSuperAdminOnly, ctrl.removeFirebaseKeyHandler);
// Festival autopilot: a daily push through every festival window, on its own.
router.get('/push-campaigns/festivals', authMiddleware, requirePermission('marketing', 'view'), ctrl.festivalAutopilotHandler);
router.put('/push-campaigns/festivals', authMiddleware, requirePermission('marketing', 'edit'), validate(festivalAutopilotSchema), ctrl.updateFestivalAutopilotHandler);
router.get('/push-campaigns', authMiddleware, requirePermission('marketing', 'view'), validate(listPushCampaignsQuerySchema, 'query'), ctrl.listPushCampaignsHandler);
router.post('/push-campaigns', authMiddleware, requirePermission('marketing', 'create'), validate(createPushCampaignSchema), ctrl.createPushCampaignHandler);
router.post('/push-campaigns/:id/cancel', authMiddleware, requirePermission('marketing', 'edit'), ctrl.cancelPushCampaignHandler);

export default router;
