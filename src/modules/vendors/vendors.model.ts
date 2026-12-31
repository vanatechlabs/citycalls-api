import { Schema, model, Document, Types } from 'mongoose';
import { PartnerIdentity, partnerIdentitySchema } from '../onboarding/partnerIdentity';
import { PartnerProfile, partnerProfileSchema } from '../onboarding/partnerProfile';

// docs/09-database-architecture.md §2 "vendors" / "vendor_technicians".
export const KYC_ITEMS = ['gst', 'pan', 'bank', 'agreement'] as const;
/** Papers of the owner that not everybody has. A missing one never makes a vendor incomplete. */
export const OPTIONAL_KYC_ITEMS = ['aadhaar', 'drivingLicence'] as const;
export const ALL_KYC_ITEMS = [...KYC_ITEMS, ...OPTIONAL_KYC_ITEMS] as const;
export type KycItem = (typeof ALL_KYC_ITEMS)[number];
export const KYC_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];
export interface IKycCheck {
  status: KycStatus;
  note?: string;
  by?: Types.ObjectId;
  at?: Date;
}

export interface IVendor extends Document {
  companyName: string;
  contactPersons: {
    name: string;
    mobile: string;
    role?: string;
    whatsappMarketingConsent: 'GRANTED' | 'REVOKED' | 'NOT_ASKED';
    email?: string;
    emailMarketingConsent: 'GRANTED' | 'REVOKED' | 'NOT_ASKED';
  }[];
  serviceAreas: { pinCodes: string[] };
  servicesOffered: Types.ObjectId[]; // Service refs
  brandsHandled: Types.ObjectId[]; // Master (BRAND) refs
  productTypesHandled: Types.ObjectId[]; // Master (PRODUCT_TYPE) refs
  skills: string[];
  gst?: string;
  pan?: string;
  bankDetails?: { accountNumber: string; ifsc: string; accountHolderName: string };
  agreement?: { url: string; expiryDate: Date };
  commissionModel: 'FIXED' | 'SERVICE_WISE';
  serviceCommissionRates: { serviceId: Types.ObjectId; rate: number }[];
  commissionRate: number; // percent, applied flat when commissionModel is FIXED — docs/manish/05 §Vendors: per-service rates are a documented extension, not built yet
  active: boolean;
  blacklisted: boolean;
  blacklistReason?: string;
  // Office checks of each KYC item (Admin → Vendor App → KYC Review). An
  // item edited by the vendor afterwards drops back to PENDING.
  kyc?: Partial<Record<KycItem, IKycCheck>>;
  signupId?: Types.ObjectId;
  partnerProfile?: PartnerProfile;
  /** Papers of the company and its owner. The PAN number itself is `pan`. */
  identity?: PartnerIdentity;
  createdAt: Date;
  updatedAt: Date;
}

const kycCheckSchema = new Schema<IKycCheck>(
  {
    status: { type: String, enum: KYC_STATUSES, default: 'PENDING' },
    note: { type: String, trim: true },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    at: Date,
  },
  { _id: false },
);

const vendorSchema = new Schema<IVendor>(
  {
    companyName: { type: String, required: true, trim: true },
    contactPersons: [
      {
        name: String,
        mobile: String,
        role: String,
        email: String,
        whatsappMarketingConsent: { type: String, enum: ['GRANTED', 'REVOKED', 'NOT_ASKED'], default: 'NOT_ASKED' },
        emailMarketingConsent: { type: String, enum: ['GRANTED', 'REVOKED', 'NOT_ASKED'], default: 'NOT_ASKED' },
      },
    ],
    serviceAreas: { pinCodes: { type: [String], default: [] } },
    servicesOffered: [{ type: Schema.Types.ObjectId, ref: 'Service' }],
    brandsHandled: [{ type: Schema.Types.ObjectId, ref: 'Master' }],
    productTypesHandled: [{ type: Schema.Types.ObjectId, ref: 'Master' }],
    skills: { type: [String], default: [] },
    gst: { type: String },
    pan: { type: String },
    bankDetails: {
      accountNumber: String,
      ifsc: String,
      accountHolderName: String,
    },
    agreement: { url: String, expiryDate: Date },
    commissionModel: { type: String, enum: ['FIXED', 'SERVICE_WISE'], default: 'FIXED' },
    serviceCommissionRates: [{ serviceId: { type: Schema.Types.ObjectId, ref: 'Service', required: true }, rate: { type: Number, min: 0, max: 100, required: true } }],
    commissionRate: { type: Number, default: 0 },
    active: { type: Boolean, default: true },
    blacklisted: { type: Boolean, default: false },
    blacklistReason: { type: String },
    kyc: {
      gst: kycCheckSchema,
      pan: kycCheckSchema,
      bank: kycCheckSchema,
      agreement: kycCheckSchema,
      aadhaar: kycCheckSchema,
      drivingLicence: kycCheckSchema,
    },
    signupId: { type: Schema.Types.ObjectId, ref: 'VendorSignup' },
    partnerProfile: { type: partnerProfileSchema, required: false },
    identity: { type: partnerIdentitySchema, required: false, select: false },
  },
  { timestamps: true }
);

vendorSchema.index({ 'serviceAreas.pinCodes': 1 });
vendorSchema.index({ active: 1, blacklisted: 1 });

export const VendorModel = model<IVendor>('Vendor', vendorSchema);

export interface IVendorTechnician extends Document {
  userId: Types.ObjectId;
  vendorId: Types.ObjectId;
  skills: string[];
  active: boolean;
  partnerProfile?: PartnerProfile;
  identity?: PartnerIdentity;
  /** Portrait shown to customers. */
  profilePhotoFileId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const vendorTechnicianSchema = new Schema<IVendorTechnician>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    vendorId: { type: Schema.Types.ObjectId, ref: 'Vendor', required: true },
    skills: { type: [String], default: [] },
    active: { type: Boolean, default: true },
    partnerProfile: { type: partnerProfileSchema, required: false },
    identity: { type: partnerIdentitySchema, required: false, select: false },
    profilePhotoFileId: { type: Schema.Types.ObjectId, ref: 'File' },
  },
  { timestamps: true }
);

vendorTechnicianSchema.index({ vendorId: 1 });

export const VendorTechnicianModel = model<IVendorTechnician>('VendorTechnician', vendorTechnicianSchema);
