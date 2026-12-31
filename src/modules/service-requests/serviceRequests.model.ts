import { BookingPrice } from '../catalog/servicePricing';
import { Schema, model, Document, Types } from 'mongoose';

export const ASSIGNEE_TYPES = ['BRANCH', 'SUB_BRANCH', 'TEAM', 'EMPLOYEE', 'VENDOR', 'OUTSOURCED_PARTNER'] as const;
export type AssigneeType = (typeof ASSIGNEE_TYPES)[number];

// Full status list per docs/07-status-transition-matrix.md §1.
export const SERVICE_REQUEST_STATUSES = [
  'NEW',
  'NEEDS_MANUAL_BRANCH_ASSIGNMENT',
  'ASSIGNED_TO_BRANCH',
  'ASSIGNED_TO_SUB_BRANCH',
  'ASSIGNED_TO_TEAM',
  'ASSIGNED_TO_EMPLOYEE',
  'ASSIGNED_TO_VENDOR',
  'OUTSOURCED',
  'REASSIGNMENT_REQUIRED',
  'ACCEPTED',
  'APPOINTMENT_SCHEDULED',
  'RESCHEDULED',
  'CUSTOMER_UNAVAILABLE',
  'TECHNICIAN_EN_ROUTE',
  'TECHNICIAN_ARRIVED',
  'INSPECTION_STARTED',
  'INSPECTION_COMPLETED',
  'ESTIMATE_PENDING',
  'ESTIMATE_SHARED',
  'AWAITING_CUSTOMER_APPROVAL',
  'ESTIMATE_APPROVED',
  'ESTIMATE_REJECTED',
  'PARTS_PENDING',
  'WORK_STARTED',
  'WORK_IN_PROGRESS',
  'ON_HOLD',
  'SERVICE_COMPLETED',
  'CUSTOMER_CONFIRMATION_PENDING',
  'PAYMENT_PENDING',
  'PARTIALLY_PAID',
  'PAID',
  'FOLLOW_UP_PENDING',
  'HAPPY_CALL_PENDING',
  'CLOSED',
  'REOPENED',
  'CANCELLED',
] as const;
export type ServiceRequestStatus = (typeof SERVICE_REQUEST_STATUSES)[number];

interface IAddressSnapshot {
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  state: string;
  pinCode: string;
  country: string;
  geo?: { lat: number; lng: number };
  /** Where [geo] came from. Missing on bookings made before 2027. */
  geoSource?: GeoSource;
  /** APPROXIMATE = only the area is known (a PIN code centre): never used to say "arrived". */
  geoAccuracy?: GeoAccuracy;
}

export const GEO_SOURCES = ['GPS', 'MAP_PIN', 'GEOCODED', 'SAVED', 'PINCODE', 'NONE'] as const;
export type GeoSource = (typeof GEO_SOURCES)[number];
export const GEO_ACCURACIES = ['EXACT', 'APPROXIMATE'] as const;
export type GeoAccuracy = (typeof GEO_ACCURACIES)[number];

/** Who pays for a repeat visit: nobody, or the customer as for a new job. */
export const BILLING_TYPES = ['NO_CHARGE', 'CHARGEABLE'] as const;
export type BillingType = (typeof BILLING_TYPES)[number];

export const CANCELLED_BY = ['CUSTOMER', 'PARTNER', 'OFFICE'] as const;

// docs/09-database-architecture.md §2 "service_requests".
export interface IServiceRequest extends Document {
  bookingAttemptId?: string;
  gateAccess?: {
    society: string;
    tower?: string;
    flat: string;
    inviteCode: string;
    sharedAt: Date;
    technicianUserId: Types.ObjectId;
    scheduledDate: Date;
    scheduledSlot: string;
  };
  // "Technician is nearby" sent to the resident — once per visit.
  arrivalAlert?: {
    technicianUserId?: Types.ObjectId;
    scheduledDate?: Date;
    scheduledSlot?: string;
    sentAt: Date;
  };
  gateArrival?: {
    state: 'AT_GATE' | 'BLOCKED';
    reportedAt: Date;
    // The visit the report belongs to — a reschedule or technician change
    // makes an old arrival report stale instead of carrying it over.
    technicianUserId?: Types.ObjectId;
    scheduledDate?: Date;
    scheduledSlot?: string;
  };
  bookingPrice?: BookingPrice;
  completionVerifiedAt?: Date;
  executionVersion?: number;
  number: string;
  customerId: Types.ObjectId;
  customerProductId?: Types.ObjectId;
  /** Every appliance booked in this visit (customerProductId is the first). */
  customerProductIds?: Types.ObjectId[];
  paymentMode?: 'ONLINE' | 'AFTER_SERVICE';
  /** Money the customer paid online while booking; applied to the invoice when it is issued. */
  prepayment?: {
    provider: 'RAZORPAY';
    orderId: string;
    paymentId: string;
    amount: number;
    paidAt: Date;
    invoiceId?: Types.ObjectId;
    appliedAt?: Date;
  };
  addressSnapshot: IAddressSnapshot;
  serviceId: Types.ObjectId;
  branchId?: Types.ObjectId;
  subBranchId?: Types.ObjectId;
  assigneeType?: AssigneeType;
  assigneeId?: Types.ObjectId;
  vendorTechnicianUserId?: Types.ObjectId;
  status: ServiceRequestStatus;
  isEscalated: boolean;
  escalationReason?: string;
  priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';
  source: string;
  relatedCallId?: Types.ObjectId;
  relatedLeadId?: Types.ObjectId;
  /** The website / phone Service Call this job was made from. */
  registrationId?: Types.ObjectId;
  symptoms: string[];
  notes?: string;
  images: string[];
  scheduledDate?: Date;
  scheduledSlot?: string;
  isReopen: boolean;
  originalServiceRequestId?: Types.ObjectId;
  sla: { dueAt?: Date; breachedAt?: Date };
  /** Field assignee must accept by this time (lib/jobAcceptance). */
  acceptDueAt?: Date;
  /** Last time a field assignee turned the job down (or let it lapse). */
  rejection?: { reason: string; at: Date; byUserId?: Types.ObjectId };
  // The field assignee asked the office to take this (already accepted) job
  // back; the office closes or reassigns it.
  quitRequest?: { reason: string; at: Date; byUserId?: Types.ObjectId };
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
  completedAt?: Date;
  closedAt?: Date;
  cancelledAt?: Date;
  cancelReason?: string;
  /** On whose wish it was cancelled; a customer's change of mind is never held against the technician. */
  cancelledBy?: (typeof CANCELLED_BY)[number];
  // When each step happened for the person who has the job now, so times can
  // be added up without reading the whole activity log.
  assignedAt?: Date;
  acceptedAt?: Date;
  enRouteAt?: Date;
  arrivedAt?: Date;
  workStartedAt?: Date;
  /** The booked time slot as real moments (from its label), for clashes and on-time arrival. */
  slotStartAt?: Date;
  slotEndAt?: Date;
  /** Last position the assigned technician's phone sent for this job. */
  lastLocation?: { lat: number; lng: number; accuracy?: number; at: Date; userId: Types.ObjectId };
  /** Repeat visits only. */
  billing?: BillingType;
  /** 1 for the first repeat visit of a case, 2 for the next one… */
  reopenAttempt?: number;
}

const serviceRequestSchema = new Schema<IServiceRequest>(
  {
    bookingAttemptId: { type: String, select: false },
    gateAccess: {
      type: new Schema<IServiceRequest['gateAccess']>({
        society: String,
        tower: String,
        flat: String,
        inviteCode: String,
        sharedAt: Date,
        technicianUserId: Schema.Types.ObjectId,
        scheduledDate: Date,
        scheduledSlot: String,
      }, { _id: false }),
      select: false,
    },
    arrivalAlert: {
      type: new Schema<IServiceRequest['arrivalAlert']>({
        technicianUserId: Schema.Types.ObjectId,
        scheduledDate: Date,
        scheduledSlot: String,
        sentAt: Date,
      }, { _id: false }),
      select: false,
    },
    gateArrival: {
      type: new Schema<IServiceRequest['gateArrival']>({
        state: { type: String, enum: ['AT_GATE', 'BLOCKED'] },
        reportedAt: Date,
        technicianUserId: Schema.Types.ObjectId,
        scheduledDate: Date,
        scheduledSlot: String,
      }, { _id: false }),
      select: false,
    },
    bookingPrice: { type: Schema.Types.Mixed },
    executionVersion: { type: Number, default: 0 },
    completionVerifiedAt: { type: Date },
    number: { type: String, required: true, unique: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    customerProductId: { type: Schema.Types.ObjectId, ref: 'CustomerProduct' },
    customerProductIds: { type: [{ type: Schema.Types.ObjectId, ref: 'CustomerProduct' }], default: undefined },
    paymentMode: { type: String, enum: ['ONLINE', 'AFTER_SERVICE'] },
    prepayment: {
      type: new Schema({
        provider: { type: String, enum: ['RAZORPAY'], required: true },
        orderId: { type: String, required: true },
        paymentId: { type: String, required: true },
        amount: { type: Number, required: true },
        paidAt: { type: Date, required: true },
        invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice' },
        appliedAt: Date,
      }, { _id: false }),
    },
    addressSnapshot: {
      line1: { type: String, required: true },
      line2: String,
      landmark: String,
      city: { type: String, required: true },
      state: { type: String, required: true },
      pinCode: { type: String, required: true },
      country: { type: String, default: 'India' },
      geo: { type: new Schema({ lat: Number, lng: Number }, { _id: false }), required: false },
      geoSource: { type: String, enum: GEO_SOURCES },
      geoAccuracy: { type: String, enum: GEO_ACCURACIES },
    },
    serviceId: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    subBranchId: { type: Schema.Types.ObjectId, ref: 'SubBranch' },
    assigneeType: { type: String, enum: ASSIGNEE_TYPES },
    vendorTechnicianUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    assigneeId: { type: Schema.Types.ObjectId },
    status: { type: String, enum: SERVICE_REQUEST_STATUSES, default: 'NEW' },
    isEscalated: { type: Boolean, default: false },
    escalationReason: { type: String },
    priority: { type: String, enum: ['LOW', 'NORMAL', 'HIGH', 'URGENT'], default: 'NORMAL' },
    source: { type: String, required: true },
    relatedCallId: { type: Schema.Types.ObjectId, ref: 'Call' },
    relatedLeadId: { type: Schema.Types.ObjectId, ref: 'Lead' },
    registrationId: { type: Schema.Types.ObjectId, ref: 'Registration' },
    symptoms: { type: [String], default: [] },
    notes: { type: String },
    images: { type: [String], default: [] },
    scheduledDate: { type: Date },
    scheduledSlot: { type: String },
    isReopen: { type: Boolean, default: false },
    originalServiceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest' },
    sla: {
      dueAt: { type: Date },
      breachedAt: { type: Date },
    },
    acceptDueAt: { type: Date },
    rejection: {
      reason: { type: String },
      at: { type: Date },
      byUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    },
    quitRequest: {
      reason: { type: String },
      at: { type: Date },
      byUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    completedAt: { type: Date },
    closedAt: { type: Date },
    cancelledAt: { type: Date },
    cancelReason: { type: String },
    cancelledBy: { type: String, enum: CANCELLED_BY },
    assignedAt: { type: Date },
    acceptedAt: { type: Date },
    enRouteAt: { type: Date },
    arrivedAt: { type: Date },
    workStartedAt: { type: Date },
    slotStartAt: { type: Date },
    slotEndAt: { type: Date },
    lastLocation: {
      type: new Schema<IServiceRequest['lastLocation']>({
        lat: { type: Number, required: true },
        lng: { type: Number, required: true },
        accuracy: Number,
        at: { type: Date, required: true },
        userId: { type: Schema.Types.ObjectId, required: true },
      }, { _id: false }),
      // Only the tracking endpoint gives it out, and only while the job runs.
      select: false,
    },
    billing: { type: String, enum: BILLING_TYPES },
    reopenAttempt: { type: Number },
  },
  { timestamps: true }
);

serviceRequestSchema.index({ branchId: 1, status: 1 });
serviceRequestSchema.index({ assigneeType: 1, assigneeId: 1, status: 1 });
serviceRequestSchema.index({ customerId: 1 });
serviceRequestSchema.index({ customerId: 1, bookingAttemptId: 1 }, {
  unique: true,
  partialFilterExpression: { bookingAttemptId: { $type: 'string' } },
});
serviceRequestSchema.index({ isEscalated: 1, status: 1 });
serviceRequestSchema.index({ 'sla.dueAt': 1, 'sla.breachedAt': 1 });
serviceRequestSchema.index({ status: 1, acceptDueAt: 1 });
// Who is busy on a day, and performance over a period.
serviceRequestSchema.index({ assigneeType: 1, assigneeId: 1, scheduledDate: 1 });
serviceRequestSchema.index({ vendorTechnicianUserId: 1, status: 1 }, { partialFilterExpression: { vendorTechnicianUserId: { $type: 'objectId' } } });
serviceRequestSchema.index({ createdAt: -1 });
// One job per Service Call; a reopened visit is linked to the first job instead.
serviceRequestSchema.index({ registrationId: 1 }, { unique: true, partialFilterExpression: { registrationId: { $type: 'objectId' } } });

export const ServiceRequestModel = model<IServiceRequest>('ServiceRequest', serviceRequestSchema);
