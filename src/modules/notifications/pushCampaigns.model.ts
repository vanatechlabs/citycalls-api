import { Schema, model, Document, Types } from 'mongoose';

// Admin-written push messages (Admin → Notifications → Send push). Each one
// goes to the customer app, the field/vendor app, or both — now or at a set
// time — and is also saved to every recipient's in-app notification list.
export const PUSH_AUDIENCES = ['CUSTOMER', 'VENDOR', 'ALL'] as const;
export type PushAudience = (typeof PUSH_AUDIENCES)[number];
export const PUSH_CAMPAIGN_STATUSES = ['SCHEDULED', 'SENDING', 'SENT', 'FAILED', 'CANCELLED'] as const;
export type PushCampaignStatus = (typeof PUSH_CAMPAIGN_STATUSES)[number];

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
  createdBy: Types.ObjectId;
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
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

pushCampaignSchema.index({ status: 1, scheduledAt: 1 });
pushCampaignSchema.index({ createdAt: -1 });

export const PushCampaignModel = model<IPushCampaign>('PushCampaign', pushCampaignSchema);
