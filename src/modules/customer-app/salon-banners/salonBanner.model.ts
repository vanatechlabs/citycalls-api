import { Document, Schema, Types, model } from 'mongoose';

export const SALON_BANNER_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type SalonBannerStatus = (typeof SALON_BANNER_STATUSES)[number];

// One slide of the top banner carousel on the customer mobile app's Salon
// tab — tag pill, two title lines (second one highlighted), description,
// a button label and a full-bleed background image.
export interface ISalonBanner extends Document {
  tagLine: string;
  titleLine1: string;
  titleLine2: string;
  description: string;
  buttonText: string;
  // false = the slide shows no button; tapping the slide still opens it.
  showButton: boolean;
  image?: string;
  altText?: string;
  // The service the banner opens in the app; empty = the app picks the
  // service whose name best matches the banner title.
  serviceId?: Types.ObjectId | null;
  sortOrder: number;
  status: SalonBannerStatus;
  createdAt: Date;
  updatedAt: Date;
}

const salonBannerSchema = new Schema<ISalonBanner>(
  {
    tagLine: { type: String, required: true, trim: true, maxlength: 60 },
    titleLine1: { type: String, required: true, trim: true, maxlength: 60 },
    titleLine2: { type: String, required: true, trim: true, maxlength: 60 },
    description: { type: String, required: true, trim: true, maxlength: 200 },
    // Kept while the button is hidden, so switching it back on restores it.
    buttonText: { type: String, trim: true, maxlength: 40, default: '' },
    showButton: { type: Boolean, default: true },
    // Attached right after creation by the shared file-upload flow, once the
    // new banner's Mongo id is available (same as the website hero slides).
    image: { type: String, trim: true },
    altText: { type: String, trim: true, maxlength: 160 },
    serviceId: { type: Schema.Types.ObjectId, ref: 'Service' },
    sortOrder: { type: Number, min: 0, default: 0 },
    status: { type: String, enum: SALON_BANNER_STATUSES, default: 'ACTIVE' },
  },
  { timestamps: true }
);

salonBannerSchema.index({ status: 1, sortOrder: 1, createdAt: 1 });

export const SalonBannerModel = model<ISalonBanner>('CustomerAppSalonBanner', salonBannerSchema, 'customerappsalonbanners');
