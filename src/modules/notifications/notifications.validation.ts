import { z } from 'zod';
import { Types } from 'mongoose';
import { PUSH_AUDIENCES, PUSH_CAMPAIGN_STATUSES } from './pushCampaigns.model';
import { NOTIFICATION_AUDIENCES, NOTIFICATION_CHANNELS, NOTIFICATION_STATUSES } from './notificationTemplates.model';

// GET /notifications/unread-count — one notification event is stored once
// per channel (IN_APP, PUSH, SMS…), so apps that show an in-app list pass
// channel=IN_APP to count each event once.
export const unreadCountQuerySchema = z.object({
  channel: z.enum(NOTIFICATION_CHANNELS).optional(),
  // Which app is asking: STAFF/VENDOR lists hide the user's own customer-side messages.
  audience: z.enum(NOTIFICATION_AUDIENCES).optional(),
});

export const listNotificationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  channel: z.enum(NOTIFICATION_CHANNELS).optional(),
  status: z.enum(NOTIFICATION_STATUSES).optional(),
  unreadOnly: z.coerce.boolean().optional(),
  audience: z.enum(NOTIFICATION_AUDIENCES).optional(),
});

// Admin → Notifications → Send push.
export const createPushCampaignSchema = z.object({
  // Picked by the page before the image upload, so the file links to it.
  id: z.string().refine((v) => Types.ObjectId.isValid(v), 'Invalid id').optional(),
  title: z.string().trim().min(1, 'Add a title').max(80, 'Keep the title under 80 characters'),
  body: z.string().trim().min(1, 'Add a message').max(300, 'Keep the message under 300 characters'),
  imageUrl: z.string().trim().max(1000)
    .refine((v) => v === '' || /^https:\/\//i.test(v), 'The image must be an https link')
    .optional(),
  audience: z.enum(PUSH_AUDIENCES),
  scheduledAt: z.coerce.date().nullable().optional(),
});

export const listPushCampaignsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(PUSH_CAMPAIGN_STATUSES).optional(),
});
