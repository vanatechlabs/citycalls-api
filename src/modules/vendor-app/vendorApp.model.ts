import { Schema, model, Document, Types } from 'mongoose';
import type { SceneClip, ThemeGraphics } from '../customer-app/storefront/themeGraphics';
import { tipStyleDbSchema, TipButton } from '../app-content/appContent.model';
import { TIP_IMAGE_POSITIONS, TIP_LAYOUTS, TipStyle } from '../app-content/tipStyle';
import type { VendorHome } from './vendorAppHome';
import { PartnerProfile, partnerProfileSchema } from '../onboarding/partnerProfile';
import { PartnerIdentity, partnerIdentitySchema } from '../onboarding/partnerIdentity';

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

// "Apply to join" requests sent from the vendor app's login screen. The office
// approves one into a Vendor + VENDOR_OWNER login, or into an Employee + login
// (partnerType), asks for more documents, or rejects it.
export const VENDOR_SIGNUP_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type VendorSignupStatus = (typeof VENDOR_SIGNUP_STATUSES)[number];

export const PARTNER_TYPES = ['VENDOR', 'EMPLOYEE'] as const;
export type PartnerType = (typeof PARTNER_TYPES)[number];

export const SIGNUP_DOCUMENT_KINDS = ['PAN', 'AADHAAR', 'PHOTO', 'CERTIFICATE', 'GST', 'BANK', 'OTHER', 'DRIVING_LICENCE'] as const;
export interface SignupDocument {
  kind: (typeof SIGNUP_DOCUMENT_KINDS)[number];
  /** Aadhaar and driving licence have two sides. */
  side?: 'FRONT' | 'BACK';
  name?: string;
  fileId: Types.ObjectId;
  at: Date;
}
/** What the office asked for. The request stays PENDING; receivedAt = the applicant answered. */
export interface DocumentsRequest {
  note: string;
  documents: string[];
  at: Date;
  by?: Types.ObjectId;
  count: number;
  receivedAt?: Date;
}

export interface VendorSignupFields {
  /** Missing on requests from before both kinds existed = VENDOR. */
  partnerType?: PartnerType;
  applicationNo?: string;
  /** Business name; an employee has none. */
  companyName?: string;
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
  exactAddress?: string;
  pincode?: string;
  district?: string;
  state?: string;
  partnerProfile?: PartnerProfile;
  identity?: PartnerIdentity;
  documents?: SignupDocument[];
  documentsRequest?: DocumentsRequest;
  employeeId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
export interface IVendorSignup extends Document, VendorSignupFields {}

const vendorSignupSchema = new Schema<IVendorSignup>(
  {
    partnerType: { type: String, enum: PARTNER_TYPES, default: 'VENDOR' },
    applicationNo: { type: String },
    companyName: { type: String, required: function (this: IVendorSignup) { return this.partnerType !== 'EMPLOYEE'; }, trim: true },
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
    exactAddress: { type: String, trim: true },
    pincode: { type: String, trim: true },
    district: { type: String, trim: true },
    state: { type: String, trim: true },
    partnerProfile: { type: partnerProfileSchema, required: false },
    identity: { type: partnerIdentitySchema, required: false, select: false },
    documents: {
      type: [new Schema<SignupDocument>({
        kind: { type: String, enum: SIGNUP_DOCUMENT_KINDS, required: true },
        side: { type: String, enum: ['FRONT', 'BACK'] },
        name: { type: String, trim: true, maxlength: 120 },
        fileId: { type: Schema.Types.ObjectId, ref: 'File', required: true },
        at: { type: Date, required: true },
      }, { _id: false })],
      default: undefined,
    },
    documentsRequest: {
      type: new Schema<DocumentsRequest>({
        note: { type: String, trim: true, maxlength: 300 },
        documents: { type: [String], default: [] },
        at: Date,
        by: { type: Schema.Types.ObjectId, ref: 'User' },
        count: { type: Number, default: 1 },
        receivedAt: Date,
      }, { _id: false }),
      required: false,
    },
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee' },
  },
  { timestamps: true },
);

vendorSignupSchema.index({ status: 1, createdAt: -1 });
vendorSignupSchema.index({ applicationNo: 1 }, { unique: true, partialFilterExpression: { applicationNo: { $type: 'string' } } });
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
  // Same looks as the customer app's tips. A banner with neither a theme nor
  // own colours keeps the app's photo look, as before.
  themeId?: Types.ObjectId | null;
  style?: TipStyle | null;
  layout?: (typeof TIP_LAYOUTS)[number];
  imagePosition?: (typeof TIP_IMAGE_POSITIONS)[number];
  button?: TipButton | null;
}

/** Screens of the partner app a banner's button can open. */
export const VENDOR_ACTION_TYPES = ['jobs', 'history', 'payouts', 'performance', 'notifications', 'profile', 'support', 'url'] as const;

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
  /** Home screen sections; missing = as the app has them. */
  home?: Partial<VendorHome>;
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
        themeId: { type: Schema.Types.ObjectId, ref: 'TipTheme' },
        style: { type: tipStyleDbSchema },
        layout: { type: String, enum: TIP_LAYOUTS },
        imagePosition: { type: String, enum: TIP_IMAGE_POSITIONS },
        button: {
          type: new Schema<TipButton>({
            text: { type: String, required: true },
            action: { type: new Schema({ type: { type: String, enum: VENDOR_ACTION_TYPES }, value: String }, { _id: false }), required: true },
          }, { _id: false }),
        },
      },
    ],
    themeMode: { type: String, enum: VENDOR_THEME_MODES, default: 'SAME_AS_CUSTOMER' },
    themeKeys: { type: [String], default: [] },
    graphicsMode: { type: String, enum: VENDOR_GRAPHICS_MODES, default: 'SAME_AS_THEME' },
    graphics: { type: Schema.Types.Mixed },
    graphicsClips: { type: Schema.Types.Mixed, default: [] },
    // Checked by vendorHomeSchema on the way in.
    home: { type: Schema.Types.Mixed },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

export const VendorAppConfigModel = model<IVendorAppConfig>('VendorAppConfig', vendorAppConfigSchema);
