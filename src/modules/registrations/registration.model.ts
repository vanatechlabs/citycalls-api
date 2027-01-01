import { Document, Schema, Types, model } from 'mongoose';

// Call lifecycle — every move is made with a note:
//   NEW (fresh, untouched) → ACTIVE / PENDING / CANCELLED
//   ACTIVE ⇄ PENDING, either → CLOSED (work done)
//   CLOSED → REOPENED (with the customer back) → ACTIVE / PENDING / CLOSED
export const REGISTRATION_STATUSES = ['NEW', 'ACTIVE', 'PENDING', 'REOPENED', 'CLOSED', 'CANCELLED'] as const;
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];

export const REGISTRATION_TRANSITIONS: Record<RegistrationStatus, RegistrationStatus[]> = {
  // (a New call can be closed straight away — e.g. solved on the phone)
  NEW: ['ACTIVE', 'PENDING', 'CLOSED', 'CANCELLED'],
  ACTIVE: ['PENDING', 'CLOSED'],
  PENDING: ['ACTIVE', 'CLOSED'],
  REOPENED: ['ACTIVE', 'PENDING', 'CLOSED'],
  CLOSED: ['REOPENED'],
  CANCELLED: [],
};

/** Pending Parts (waiting for a spare part) is for Home Appliance calls only — not HiGlow, ClapPro, cleaning or pest control. */
export const takesSpareParts = (serviceCategory?: string | null) => /appliance/i.test(serviceCategory ?? '');

// Bumped when the status set changes; documents below it are upgraded on
// server start (see registrationLifecycle.migration.ts).
export const REGISTRATION_LIFECYCLE_VERSION = 2;

// Who did something, snapshotted so the name still shows if the user is
// later renamed or removed.
export interface RegistrationActor {
  userId?: Types.ObjectId;
  name: string;
}

// Who looks after a call: an office user, or a branch / sub-branch. The name is
// copied in so old calls still read correctly after a rename.
export const CALL_OWNER_TYPES = ['STAFF', 'BRANCH', 'SUB_BRANCH'] as const;
export type CallOwnerType = (typeof CALL_OWNER_TYPES)[number];

export interface CallOwner {
  type: CallOwnerType;
  refId: Types.ObjectId;
  name: string;
}

export interface StageNote {
  note: string;
  by: RegistrationActor;
  at: Date;
}

export interface StatusHistoryEntry {
  from?: RegistrationStatus;
  to: RegistrationStatus;
  // Moved to Pending as "Pending Parts" (waiting for a spare part).
  partPending?: boolean;
  note?: string;
  // Moved because the job made from this call moved, not by hand.
  viaJob?: boolean;
  by: RegistrationActor;
  at: Date;
}

export const REGISTRATION_SOURCES = ['ADMIN', 'WEBSITE'] as const;
export type RegistrationSource = (typeof REGISTRATION_SOURCES)[number];

export const ISSUE_FREQUENCIES = ['Always', 'Sometimes', 'Occasionally', 'Once'] as const;

// Help Now bookings: how the customer pays and where that stands.
//   ONLINE:        PENDING (checkout opened, not paid yet) → PAID, or FAILED
//   AFTER_SERVICE: TO_COLLECT (the helper collects the amount)
export const PAYMENT_MODES = ['ONLINE', 'AFTER_SERVICE'] as const;
export const PAYMENT_STATUSES = ['PENDING', 'PAID', 'FAILED', 'TO_COLLECT'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface RegistrationPayment {
  mode: PaymentMode;
  status: PaymentStatus;
  // Rupees: booking value, coupon discount, and what the customer pays.
  subtotal: number;
  discount: number;
  amount: number;
  couponCode?: string;
  gateway?: 'RAZORPAY';
  orderId?: string;
  paymentId?: string;
  paidAt?: Date;
  failureReason?: string;
  updatedAt?: Date;
}

export interface IRegistration extends Document {
  registrationNo: string;
  source: RegistrationSource;

  // Personal information — same fields as nextfrontend's BookingModal Step1.
  fullName: string;
  email: string;
  phone: string;
  altPhone?: string;
  address: string;
  pincode: string;
  city: string;
  state: string;
  language?: string;
  heardFrom?: string;
  referenceName?: string;
  instructions?: string;

  // Service picked from the navbar service links (Navbar List). Name and
  // category are copied in so the booking still reads correctly if that
  // navlink is later renamed or deleted.
  serviceId?: Types.ObjectId;
  serviceName: string;
  serviceCategory?: string;
  // Group within a website's own call section (HiGlow: the menu category).
  serviceGroup?: string;

  // Issue details — same fields as BookingModal Step2.
  brand?: string;
  modelNumber?: string;
  applianceType?: string;
  capacity?: string;
  issues: string[];
  issueDescription: string;
  photos: string[];
  issueFrequency?: string;
  safetyConcern?: string;

  // Schedule — BookingModal Step3.
  preferredDate?: Date;
  timeSlot?: string;
  /** Asked for on the website, but no place could be held: the office agrees the time with the customer. */
  timeToConfirm?: boolean;

  couponCode?: string;
  status: RegistrationStatus;
  // A Pending call waiting for a spare part — still in the Pending Call list,
  // in the Pending Parts Call list. Cleared when the call leaves Pending.
  partPending?: boolean;
  lifecycleVersion?: number;
  // Note of the latest status move (every move's note is in statusHistory).
  lastNote?: StageNote;
  // From the earlier Pending → Active → Completed flow; kept for old records.
  activationNote?: StageNote;
  completionNote?: StageNote;
  statusHistory: StatusHistoryEntry[];
  // Service-specific answers that have no dedicated field (e.g. "Outdoor
  // unit accessible?: Yes", "Approx. AC age: 1–3 years") — website bookings.
  extraDetails: { label: string; value: string }[];
  // Help Now bookings only.
  payment?: RegistrationPayment;
  // Unread until someone opens it in admin; drives the sidebar badges and
  // the new-registration popup. Admin-created ones start read.
  viewedAt?: Date;
  viewedBy?: RegistrationActor;
  // The "service request received" WhatsApp to the customer.
  whatsapp?: { status: 'SENT' | 'FAILED' | 'SKIPPED'; at: Date; error?: string };
  // "Call Owner" — set in admin only, never by the website booking form.
  callOwner?: CallOwner;
  // The dispatch job made from this call (technician, live status, payment).
  serviceRequestId?: Types.ObjectId;
  // Catalogue service picked when the call became a job. Suggested the next
  // time a call comes in for the same service text; not set when the person
  // converting it said not to remember.
  catalogServiceId?: Types.ObjectId;
  createdBy?: RegistrationActor;
  // Last person to change anything (edit or status move) — "Updated By".
  updatedBy?: RegistrationActor;
  createdAt: Date;
  updatedAt: Date;
}

const actorSchema = new Schema<RegistrationActor>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    name: { type: String, required: true, trim: true },
  },
  { _id: false }
);

const stageNoteSchema = new Schema<StageNote>(
  {
    note: { type: String, required: true, trim: true, maxlength: 1000 },
    by: { type: actorSchema, required: true },
    at: { type: Date, required: true },
  },
  { _id: false }
);

const statusHistorySchema = new Schema<StatusHistoryEntry>(
  {
    from: { type: String, enum: REGISTRATION_STATUSES },
    to: { type: String, enum: REGISTRATION_STATUSES, required: true },
    partPending: { type: Boolean },
    note: { type: String, trim: true, maxlength: 1000 },
    viaJob: { type: Boolean },
    by: { type: actorSchema, required: true },
    at: { type: Date, required: true },
  },
  { _id: false }
);

const registrationSchema = new Schema<IRegistration>(
  {
    registrationNo: { type: String, required: true, unique: true },
    source: { type: String, enum: REGISTRATION_SOURCES, default: 'ADMIN' },

    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 160 },
    phone: { type: String, required: true, trim: true, maxlength: 15 },
    altPhone: { type: String, trim: true, maxlength: 15 },
    address: { type: String, required: true, trim: true, maxlength: 300 },
    pincode: { type: String, required: true, trim: true, maxlength: 6 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    state: { type: String, required: true, trim: true, maxlength: 80 },
    language: { type: String, trim: true, maxlength: 40 },
    heardFrom: { type: String, trim: true, maxlength: 60 },
    referenceName: { type: String, trim: true, maxlength: 120 },
    instructions: { type: String, trim: true, maxlength: 300 },

    serviceId: { type: Schema.Types.ObjectId, ref: 'CityCallsNavbarService' },
    serviceName: { type: String, required: true, trim: true, maxlength: 150 },
    serviceCategory: { type: String, trim: true, maxlength: 120 },
    serviceGroup: { type: String, trim: true, maxlength: 120 },

    brand: { type: String, trim: true, maxlength: 80 },
    modelNumber: { type: String, trim: true, maxlength: 80 },
    applianceType: { type: String, trim: true, maxlength: 80 },
    capacity: { type: String, trim: true, maxlength: 80 },
    issues: { type: [String], default: [] },
    issueDescription: { type: String, required: true, trim: true, maxlength: 500 },
    photos: { type: [String], default: [] },
    issueFrequency: { type: String, enum: ISSUE_FREQUENCIES },
    safetyConcern: { type: String, trim: true, maxlength: 80 },

    preferredDate: { type: Date },
    timeSlot: { type: String, trim: true, maxlength: 40 },
    timeToConfirm: { type: Boolean },

    couponCode: { type: String, trim: true, uppercase: true, maxlength: 40 },
    status: { type: String, enum: REGISTRATION_STATUSES, default: 'NEW' },
    partPending: { type: Boolean },
    lifecycleVersion: { type: Number, default: REGISTRATION_LIFECYCLE_VERSION },
    lastNote: { type: stageNoteSchema },
    activationNote: { type: stageNoteSchema },
    completionNote: { type: stageNoteSchema },
    statusHistory: { type: [statusHistorySchema], default: [] },
    extraDetails: {
      type: [new Schema({ label: { type: String, trim: true, maxlength: 80 }, value: { type: String, trim: true, maxlength: 200 } }, { _id: false })],
      default: [],
    },
    payment: {
      type: new Schema(
        {
          mode: { type: String, enum: PAYMENT_MODES, required: true },
          status: { type: String, enum: PAYMENT_STATUSES, required: true },
          subtotal: { type: Number, min: 0 },
          discount: { type: Number, min: 0, default: 0 },
          amount: { type: Number, min: 0, required: true },
          couponCode: { type: String, trim: true, uppercase: true, maxlength: 40 },
          gateway: { type: String, enum: ['RAZORPAY'] },
          orderId: { type: String, trim: true, maxlength: 80 },
          paymentId: { type: String, trim: true, maxlength: 80 },
          paidAt: { type: Date },
          failureReason: { type: String, trim: true, maxlength: 300 },
          updatedAt: { type: Date },
        },
        { _id: false }
      ),
    },
    viewedAt: { type: Date },
    viewedBy: { type: actorSchema },
    whatsapp: {
      type: new Schema(
        { status: { type: String, enum: ['SENT', 'FAILED', 'SKIPPED'] }, at: { type: Date }, error: { type: String, maxlength: 500 } },
        { _id: false }
      ),
    },
    callOwner: {
      type: new Schema<CallOwner>(
        {
          type: { type: String, enum: CALL_OWNER_TYPES, required: true },
          refId: { type: Schema.Types.ObjectId, required: true },
          name: { type: String, required: true, trim: true, maxlength: 120 },
        },
        { _id: false }
      ),
    },
    serviceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest' },
    catalogServiceId: { type: Schema.Types.ObjectId, ref: 'Service' },
    createdBy: { type: actorSchema },
    updatedBy: { type: actorSchema },
  },
  { timestamps: true }
);

registrationSchema.index({ status: 1, createdAt: -1 });
registrationSchema.index({ phone: 1 });
registrationSchema.index({ viewedAt: 1, createdAt: -1 });
registrationSchema.index({ 'callOwner.refId': 1, createdAt: -1 });
registrationSchema.index({ serviceCategory: 1, serviceName: 1, createdAt: -1 });
// Request list: newest first across both systems, and finding a job's call.
registrationSchema.index({ createdAt: -1, _id: -1 });
registrationSchema.index({ serviceRequestId: 1 }, { sparse: true });

export const RegistrationModel = model<IRegistration>('Registration', registrationSchema, 'registrations');
