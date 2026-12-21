import { Schema, model, Document, Types } from 'mongoose';

// Admin-written push messages (Admin → Notifications → Send push). Each one
// goes to the customer app, the field/vendor app, or both — now or at a set
// time — and is also saved to every recipient's in-app notification list.
export const PUSH_AUDIENCES = ['CUSTOMER', 'VENDOR', 'ALL'] as const;
export type PushAudience = (typeof PUSH_AUDIENCES)[number];
export const PUSH_CAMPAIGN_STATUSES = ['SCHEDULED', 'SENDING', 'SENT', 'FAILED', 'CANCELLED'] as const;
export type PushCampaignStatus = (typeof PUSH_CAMPAIGN_STATUSES)[number];
// DAILY: after each send the next day's copy is scheduled, until repeatUntil
// (e.g. a Christmas greeting every morning until the festival ends).
export const PUSH_REPEATS = ['NONE', 'DAILY'] as const;
export type PushRepeat = (typeof PUSH_REPEATS)[number];

export interface IPushCampaign extends Document {
  title: string;
  body: string;
  imageUrl?: string;
  audience: PushAudience;
  status: PushCampaignStatus;
  scheduledAt: Date;
  sentAt?: Date;
  cancelledAt?: Date;
  stats: {
    // People who got it in their in-app list.
    recipients: number;
    // Phones FCM was asked to reach, and how many it accepted.
    devices: number;
    delivered: number;
    failed: number;
  };
  // True when the server had no Firebase key at send time: in-app only.
  pushSkipped?: boolean;
  lastError?: string;
  repeat: PushRepeat;
  // Last moment a daily copy may go out (end of the chosen day, India time).
  repeatUntil?: Date;
  // 'HH:mm' India time for the daily copies; unset = same time as the first.
  dailyTime?: string;
  // Messages that take turns, one per day (day 1 = the first). Empty = the
  // same title/body every day.
  messages?: { title: string; body: string }[];
  // The first message of a daily series, and which send this one is (1, 2…).
  seriesId?: Types.ObjectId;
  occurrence?: number;
  // Festival autopilot (festivalAutopilot.ts): one per festival day and app,
  // e.g. "festival:christmas-2026:2026-12-24:CUSTOMER". Unset = written by hand.
  autoKey?: string;
  festivalId?: string;
  festivalDate?: string;
  // Unset for autopilot messages.
  createdBy?: Types.ObjectId;
  cancelledBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const pushCampaignSchema = new Schema<IPushCampaign>(
  {
    title: { type: String, required: true, trim: true, maxlength: 80 },
    body: { type: String, required: true, trim: true, maxlength: 300 },
    imageUrl: { type: String, trim: true },
    audience: { type: String, enum: PUSH_AUDIENCES, required: true },
    status: { type: String, enum: PUSH_CAMPAIGN_STATUSES, default: 'SCHEDULED' },
    scheduledAt: { type: Date, required: true },
    sentAt: { type: Date },
    cancelledAt: { type: Date },
    stats: {
      recipients: { type: Number, default: 0 },
      devices: { type: Number, default: 0 },
      delivered: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
    },
    pushSkipped: { type: Boolean },
    lastError: { type: String },
    repeat: { type: String, enum: PUSH_REPEATS, default: 'NONE' },
    repeatUntil: { type: Date },
    dailyTime: { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    messages: {
      type: [new Schema({ title: { type: String, required: true, maxlength: 80 }, body: { type: String, required: true, maxlength: 300 } }, { _id: false })],
      default: undefined,
    },
    seriesId: { type: Schema.Types.ObjectId, ref: 'PushCampaign' },
    occurrence: { type: Number, min: 1 },
    autoKey: { type: String },
    festivalId: { type: String },
    festivalDate: { type: String },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

pushCampaignSchema.index({ status: 1, scheduledAt: 1 });
pushCampaignSchema.index({ createdAt: -1 });
// One copy per day of a series, even if two server copies finish a send at once.
pushCampaignSchema.index({ seriesId: 1, occurrence: 1 }, { unique: true, partialFilterExpression: { seriesId: { $exists: true } } });
// The autopilot plans each festival day once, even with two server copies.
pushCampaignSchema.index({ autoKey: 1 }, { unique: true, partialFilterExpression: { autoKey: { $exists: true } } });
pushCampaignSchema.index({ festivalId: 1, festivalDate: 1 });

export const PushCampaignModel = model<IPushCampaign>('PushCampaign', pushCampaignSchema);
