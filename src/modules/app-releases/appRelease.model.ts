import { Document, Schema, Types, model } from 'mongoose';

// Admin → Customer App / Vendor App → App Updates. Each row is one APK the
// office uploaded; phones are offered the newest LIVE one. The file itself is
// kept in MongoDB (GridFS bucket "apks"): the API's own disk is wiped on every
// deploy, and an APK is too big for the image host.

export const RELEASE_APPS = ['CUSTOMER', 'VENDOR'] as const;
export type ReleaseApp = (typeof RELEASE_APPS)[number];

/** The Android package each app must be. */
export const APP_PACKAGES: Record<ReleaseApp, string> = {
  CUSTOMER: 'com.citycalls.customer',
  VENDOR: 'com.citycalls.citycalls_vendor',
};

// DRAFT — uploaded, phones don't see it. LIVE — offered to phones.
// PAUSED — was live, stopped by the office. ARCHIVED — deleted after it had
// been live; the row stays so its build number is never used twice.
export const RELEASE_STATUSES = ['DRAFT', 'LIVE', 'PAUSED', 'ARCHIVED'] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];

export interface IAppRelease extends Document {
  app: ReleaseApp;
  versionName: string;
  versionCode: number;
  notes: string;
  mandatory: boolean;
  status: ReleaseStatus;
  fileId?: Types.ObjectId;
  sizeBytes: number;
  sha256: string;
  minSdk?: number;
  abis: string[];
  certSha256: string;
  debugCert: boolean;
  debuggable: boolean;
  downloads: number;
  publishedAt?: Date;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const appReleaseSchema = new Schema<IAppRelease>(
  {
    app: { type: String, enum: RELEASE_APPS, required: true },
    versionName: { type: String, required: true, trim: true, maxlength: 60 },
    versionCode: { type: Number, required: true, min: 1 },
    notes: { type: String, trim: true, default: '', maxlength: 1000 },
    mandatory: { type: Boolean, default: false },
    status: { type: String, enum: RELEASE_STATUSES, default: 'DRAFT' },
    fileId: { type: Schema.Types.ObjectId },
    sizeBytes: { type: Number, required: true },
    sha256: { type: String, required: true },
    minSdk: Number,
    abis: { type: [String], default: [] },
    certSha256: { type: String, required: true },
    debugCert: { type: Boolean, default: false },
    debuggable: { type: Boolean, default: false },
    downloads: { type: Number, default: 0 },
    publishedAt: Date,
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);
appReleaseSchema.index({ app: 1, status: 1, versionCode: -1 });

export const AppReleaseModel = model<IAppRelease>('AppRelease', appReleaseSchema);
