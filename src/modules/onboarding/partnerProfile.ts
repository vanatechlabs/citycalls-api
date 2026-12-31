import { Schema } from 'mongoose';

// What a field partner can do, where and when. The same block sits on
// Employee, VendorTechnician and Vendor as `partnerProfile`, so the
// assignment engine reads one shape for everyone.
export const CERTIFICATE_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;

export interface PartnerCertificate {
  _id?: unknown;
  /** SKILL master key it proves, when it is about one skill. */
  skillKey?: string;
  name: string;
  issuedAt?: Date;
  expiresAt?: Date;
  /** Private file id (never a public URL). */
  fileId?: unknown;
  status: (typeof CERTIFICATE_STATUSES)[number];
  note?: string;
}

export interface PartnerProfile {
  /** BUSINESS_CATEGORY master keys: HIGLOW, CLAPPRO, HOME_APPLIANCES, PEST_CONTROL, HOME_CLEANING… */
  businessCategories: string[];
  /** SKILL master keys. */
  skillKeys: string[];
  certificates: PartnerCertificate[];
  preferredPincodes: string[];
  localities: { pincode: string; name: string }[];
  /** 0 = Sunday … 6 = Saturday. Empty = every day. */
  workingDays: number[];
  /** "HH:mm", India time. Missing = any time. */
  workingHours?: { start: string; end: string };
  experienceYears?: number;
  /** Set when a person (not the backfill) confirmed this block. */
  confirmedAt?: Date;
}

const hhmm = { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/ };

export const partnerProfileSchema = new Schema<PartnerProfile>(
  {
    businessCategories: { type: [String], default: [] },
    skillKeys: { type: [String], default: [] },
    certificates: {
      type: [
        new Schema<PartnerCertificate>({
          skillKey: { type: String, trim: true },
          name: { type: String, required: true, trim: true, maxlength: 120 },
          issuedAt: Date,
          expiresAt: Date,
          fileId: { type: Schema.Types.ObjectId, ref: 'File' },
          status: { type: String, enum: CERTIFICATE_STATUSES, default: 'PENDING' },
          note: { type: String, trim: true, maxlength: 300 },
        }),
      ],
      default: [],
    },
    preferredPincodes: { type: [String], default: [] },
    localities: { type: [new Schema({ pincode: String, name: String }, { _id: false })], default: [] },
    workingDays: { type: [Number], default: [] },
    workingHours: { type: new Schema({ start: hhmm, end: hhmm }, { _id: false }), required: false },
    experienceYears: { type: Number, min: 0, max: 60 },
    confirmedAt: Date,
  },
  { _id: false },
);
