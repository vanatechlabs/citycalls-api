import { z } from 'zod';
import { Types } from 'mongoose';
import { PUSH_AUDIENCES, PUSH_CAMPAIGN_STATUSES, PUSH_REPEATS } from './pushCampaigns.model';
import { PARTNER_EVENTS } from '../partner-notifications/partnerMessages';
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
  // Send every day until (and including) repeatUntil, a YYYY-MM-DD date.
  repeat: z.enum(PUSH_REPEATS).default('NONE'),
  repeatUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the last day').optional(),
  dailyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Pick the time of day').optional(),
  // More messages for the following days; they take turns with the first.
  variants: z.array(z.object({
    title: z.string().trim().min(1, 'Add a title').max(80, 'Keep the title under 80 characters'),
    body: z.string().trim().min(1, 'Add a message').max(300, 'Keep the message under 300 characters'),
  })).max(6, 'Add at most 6 more messages').optional(),
}).superRefine((v, ctx) => {
  if (v.repeat === 'DAILY' && !v.repeatUntil) {
    ctx.addIssue({ code: 'custom', path: ['repeatUntil'], message: 'Pick the last day to send' });
  }
});

// Admin → Notifications → Phone pop-ups: the service-account .json, as text.
export const firebaseKeySchema = z.object({
  serviceAccount: z.string().trim().min(2, 'Upload the key file').max(20_000, 'This file is too big to be a Firebase key'),
});

// Notifications → Templates. Anything else sent along is dropped.
export const updateTemplateSchema = z.object({
  bodyTemplate: z.string().trim().min(1, 'Write the message').max(20_000).optional(),
  subjectTemplate: z.string().max(300).optional(),
  active: z.boolean().optional(),
  // The exact name of the live API campaign in AiSensy; empty = not set up.
  campaignName: z.string().trim().max(100, 'Keep the campaign name under 100 characters').nullable().optional(),
});

export const partnerMessageLogQuerySchema = z.object({
  event: z.enum(PARTNER_EVENTS).optional(),
  status: z.enum(NOTIFICATION_STATUSES).optional(),
  q: z.string().trim().max(60).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const recordIdSchema = z.object({ id: z.string().refine((v) => Types.ObjectId.isValid(v), 'Invalid id') });

export const listPushCampaignsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(PUSH_CAMPAIGN_STATUSES).optional(),
});

// Admin → Notifications → Festival autopilot.
export const festivalAutopilotSchema = z.object({
  enabled: z.boolean().optional(),
  // Daytime only, so nobody gets a festival push at night.
  sendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Pick the time of day')
    .refine((v) => v >= '07:00' && v <= '21:00', 'Pick a time between 7 AM and 9 PM')
    .optional(),
  fieldGreeting: z.boolean().optional(),
  skip: z.object({ festivalId: z.string().trim().min(1).max(80), skipped: z.boolean() }).optional(),
});
