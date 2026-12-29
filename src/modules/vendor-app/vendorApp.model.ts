import { Schema, model, Document, Types } from 'mongoose';
import type { SceneClip, ThemeGraphics } from '../customer-app/storefront/themeGraphics';

// Last known position of every field user (employee or vendor technician).
// One row per user, overwritten on each live-location ping — the office's
// "Live technicians" panel and dispatch suggestions read it. Not a trail.
export interface IFieldLocation extends Document {
  userId: Types.ObjectId;
  geo: { lat: number; lng: number };
  at: Date;
  serviceRequestId?: Types.ObjectId;
}

const fieldLocationSchema = new Schema<IFieldLocation>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    geo: { type: new Schema({ lat: Number, lng: Number }, { _id: false }), required: true },
    at: { type: Date, required: true },
    serviceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest' },
  },
  { timestamps: false },
);

export const FieldLocationModel = model<IFieldLocation>('FieldLocation', fieldLocationSchema);

// "Become a partner" requests sent from the vendor app's login screen. The
// office approves one into a Vendor + VENDOR_OWNER login, or rejects it.
export const VENDOR_SIGNUP_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type VendorSignupStatus = (typeof VENDOR_SIGNUP_STATUSES)[number];

export interface IVendorSignup extends Document {
  companyName: string;
  contactName: string;
  mobile: string;
  email?: string;
  city: string;
  pinCodes: string[];
  skills: string[];
  teamSize?: number;
  gst?: string;
  pan?: string;
  note?: string;
  status: VendorSignupStatus;
  reviewNote?: string;
  reviewedBy?: Types.ObjectId;
  reviewedAt?: Date;
  vendorId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const vendorSignupSchema = new Schema<IVendorSignup>(
  {
    companyName: { type: String, required: true, trim: true },
    contactName: { type: String, required: true, trim: true },
    mobile: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    city: { type: String, required: true, trim: true },
    pinCodes: { type: [String], default: [] },
    skills: { type: [String], default: [] },
    teamSize: { type: Number, min: 1, max: 500 },
    gst: { type: String, trim: true, uppercase: true },
    pan: { type: String, trim: true, uppercase: true },
    note: { type: String, trim: true },
    status: { type: String, enum: VENDOR_SIGNUP_STATUSES, default: 'PENDING' },
    reviewNote: { type: String, trim: true },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: Date,
    vendorId: { type: Schema.Types.ObjectId, ref: 'Vendor' },
  },
  { timestamps: true },
);

vendorSignupSchema.index({ status: 1, createdAt: -1 });
// One open request per number; a rejected number may apply again.
vendorSignupSchema.index({ mobile: 1 }, { unique: true, partialFilterExpression: { status: 'PENDING' } });

export const VendorSignupModel = model<IVendorSignup>('VendorSignup', vendorSignupSchema);

// Partner-app settings the office edits from Admin → Vendor App → App Settings.
export interface IVendorAppBanner {
  _id?: Types.ObjectId;
  tag: string;
  title: string;
  body: string;
  imageUrl?: string;
  active: boolean;
  order: number;
}

export const VENDOR_THEME_MODES = ['SAME_AS_CUSTOMER', 'PICK', 'OFF'] as const;
export type VendorThemeMode = (typeof VENDOR_THEME_MODES)[number];

// 3D look of those festivals here: as set on each theme, one look of the
// partner app's own for every festival, or none.
export const VENDOR_GRAPHICS_MODES = ['SAME_AS_THEME', 'CUSTOM', 'OFF'] as const;
export type VendorGraphicsMode = (typeof VENDOR_GRAPHICS_MODES)[number];

export interface IVendorAppConfig extends Document {
  key: 'default';
  acceptMinutes?: number;
  supportPhone?: string;
  supportWhatsapp?: string;
  signupsOpen: boolean;
  banners: IVendorAppBanner[];
  // Festival look of the partner app: the customer app's festival themes
  // as they are, only the ones picked here, or none.
  themeMode: VendorThemeMode;
  themeKeys: string[];
  graphicsMode: VendorGraphicsMode;
  graphics?: ThemeGraphics;
  // The own look filmed for each festival, by theme key.
  graphicsClips: (SceneClip & { key: string })[];
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const vendorAppConfigSchema = new Schema<IVendorAppConfig>(
  {
    key: { type: String, enum: ['default'], default: 'default', unique: true },
    acceptMinutes: { type: Number, min: 1, max: 1440 },
    supportPhone: { type: String, trim: true },
    supportWhatsapp: { type: String, trim: true },
    signupsOpen: { type: Boolean, default: true },
    banners: [
      {
        tag: { type: String, trim: true, default: '' },
        title: { type: String, required: true, trim: true },
        body: { type: String, trim: true, default: '' },
        imageUrl: { type: String, trim: true },
        active: { type: Boolean, default: true },
        order: { type: Number, default: 0 },
      },
    ],
    themeMode: { type: String, enum: VENDOR_THEME_MODES, default: 'SAME_AS_CUSTOMER' },
    themeKeys: { type: [String], default: [] },
    graphicsMode: { type: String, enum: VENDOR_GRAPHICS_MODES, default: 'SAME_AS_THEME' },
    graphics: { type: Schema.Types.Mixed },
    graphicsClips: { type: Schema.Types.Mixed, default: [] },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

export const VendorAppConfigModel = model<IVendorAppConfig>('VendorAppConfig', vendorAppConfigSchema);
