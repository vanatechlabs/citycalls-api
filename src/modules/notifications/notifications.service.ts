import { NotificationModel, NotificationTemplateModel, NotificationAudience } from './notificationTemplates.model';
import { ConflictError, NotFoundError, ForbiddenError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { AccessTokenPayload } from '../../lib/jwt';
import { isPartnerEvent } from '../partner-notifications/partnerMessages';

interface ListParams {
  page: number;
  limit: number;
  channel?: string;
  status?: string;
  unreadOnly?: boolean;
  audience?: NotificationAudience;
}

// Customer-side triggers, for records saved before `audience` existed.
const CUSTOMER_TRIGGERS = [
  'OTP_LOGIN', 'SERVICE_COMPLETION_OTP', 'ESTIMATE_SHARED', 'ESTIMATE_CONFIRMED', 'INVOICE_GENERATED',
  'PAYMENT_RECEIVED', 'PROFORMA_INVOICE_SHARED', 'GATE_INVITE_SHARED', 'GATE_INVITE_CLEARED',
  'TECHNICIAN_NEARBY', 'COMPLAINT_RESPONDED', 'REOPEN_APPROVED', 'REOPEN_REJECTED',
];

/**
 * Narrows a user's list to one app. Staff and vendor screens never show the
 * person's own customer-side messages (OTP, estimates, booking updates);
 * the customer app shows only those (plus broadcasts to customers).
 */
export function audienceFilter(audience?: NotificationAudience): Record<string, unknown> {
  if (!audience) return {};
  if (audience === 'CUSTOMER') {
    return { $or: [{ audience: 'CUSTOMER' }, { audience: { $exists: false } }] };
  }
  return {
    $or: [
      // The admin bell is STAFF only; the field app also shows vendor items
      // (vendor job alerts, broadcasts to the field app).
      { audience: audience === 'STAFF' ? 'STAFF' : { $in: ['STAFF', 'VENDOR'] } },
      {
        audience: { $exists: false },
        triggerKey: { $nin: CUSTOMER_TRIGGERS, $not: /^SERVICE_REQUEST_(?!ASSIGNED$)/ },
      },
    ],
  };
}

export async function listMyNotifications(userId: string, params: ListParams) {
  const filter: Record<string, unknown> = { recipientUserId: userId, ...audienceFilter(params.audience) };
  if (params.channel) filter.channel = params.channel;
  if (params.status) filter.status = params.status;
  if (params.unreadOnly) filter.readAt = { $exists: false };

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    NotificationModel.find(filter).skip(skip).limit(params.limit).sort({ createdAt: -1 }),
    NotificationModel.countDocuments(filter),
  ]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

export async function markRead(id: string, userId: string) {
  const notification = await NotificationModel.findById(id);
  if (!notification) throw new NotFoundError('Notification not found');
  if (notification.recipientUserId?.toString() !== userId) {
    throw new ForbiddenError('You can only mark your own notifications as read');
  }

  notification.status = 'READ';
  notification.readAt = new Date();
  await notification.save();
  return notification;
}

// Without [channel] every per-channel copy of an event is counted (and
// SMS/WhatsApp copies are never marked read), so callers showing an in-app
// list should pass channel=IN_APP.
export async function getUnreadCount(userId: string, channel?: string, audience?: NotificationAudience) {
  return NotificationModel.countDocuments({
    recipientUserId: userId,
    readAt: { $exists: false },
    ...(channel ? { channel } : {}),
    ...audienceFilter(audience),
  });
}

// Admin template management — docs/11-complete-api-contracts.md §2 "Notifications" row.
export async function listTemplates(triggerKey?: string) {
  const filter: Record<string, unknown> = {};
  if (triggerKey) filter.triggerKey = triggerKey;
  return NotificationTemplateModel.find(filter).sort({ triggerKey: 1, channel: 1 });
}

export interface TemplateChange { bodyTemplate?: string; subjectTemplate?: string; active?: boolean; campaignName?: string | null }

export async function updateTemplate(id: string, { campaignName, ...data }: TemplateChange, actor: AccessTokenPayload) {
  const before = await NotificationTemplateModel.findById(id).lean();
  if (!before) throw new NotFoundError('Notification template not found');
  if (campaignName !== undefined && !(before.channel === 'WHATSAPP' && isPartnerEvent(before.triggerKey))) {
    throw new ConflictError('The campaign name can only be set for the partner messages', 'CAMPAIGN_NOT_EDITABLE');
  }
  const template = await NotificationTemplateModel.findByIdAndUpdate(id, {
    $set: { ...data, ...(campaignName ? { campaignName } : {}) },
    ...(campaignName === null || campaignName === '' ? { $unset: { campaignName: 1 } } : {}),
  }, { new: true, runValidators: true });
  if (!template) throw new NotFoundError('Notification template not found');
  const parts = (row: { active: boolean; campaignName?: string }) => ({ active: row.active, campaignName: row.campaignName });
  await logActivity({ entityType: 'NOTIFICATION_TEMPLATE', entityId: id, user: actor, action: 'UPDATED', module: 'notifications', oldValue: parts(before), newValue: { trigger: template.triggerKey, channel: template.channel, ...parts(template) } });
  return template;
}
