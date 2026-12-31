import { z } from 'zod';
import { SERVICE_REQUEST_STATUSES, ASSIGNEE_TYPES, BILLING_TYPES, CANCELLED_BY, GEO_ACCURACIES, GEO_SOURCES } from './serviceRequests.model';

const addressSnapshotSchema = z.object({
  line1: z.string().min(1),
  line2: z.string().optional(),
  landmark: z.string().optional(),
  city: z.string().min(1),
  state: z.string().min(1),
  pinCode: z.string().regex(/^\d{6}$/),
  country: z.string().default('India'),
  // Map pin chosen at booking: lets the field app navigate and lets the API
  // tell the resident when their technician is close.
  geo: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
  // Apps older than 2027 send only the pin; createServiceRequest fills these in.
  geoSource: z.enum(GEO_SOURCES).optional(),
  geoAccuracy: z.enum(GEO_ACCURACIES).optional(),
});

const objectId = z.string().regex(/^[a-f0-9]{24}$/i);
// What the customer chose on the booking screens. Prices always come from the
// server; these only say which admin-set price applies and how many units.
const bookingChoiceShape = {
  hours: z.number().int().min(1).max(16).optional(),
  helpers: z.number().int().min(1).max(4).optional(),
  quantity: z.number().int().min(1).max(10).optional(),
  optionKey: z.string().trim().min(1).max(40).optional(),
};

export const bookingQuoteSchema = z.object({
  serviceId: objectId,
  addressSnapshot: addressSnapshotSchema,
  ...bookingChoiceShape,
});

export const createServiceRequestSchema = z.object({
  ...bookingChoiceShape,
  // Several appliances of the same kind can be booked in one visit.
  customerProductIds: z.array(objectId).max(10).optional(),
  paymentMode: z.enum(['ONLINE', 'AFTER_SERVICE']).optional(),
  bookingAttemptId: z.string().uuid().optional(),
  expectedTotal: z.number().nonnegative().optional(),
  customerId: z.string(),
  customerProductId: z.string().optional(),
  addressSnapshot: addressSnapshotSchema,
  serviceId: z.string(),
  symptoms: z.array(z.string()).default([]),
  notes: z.string().optional(),
  images: z.array(z.string()).default([]),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).default('NORMAL'),
  source: z.enum(['CUSTOMER_APP', 'CALL', 'LEAD_CONVERSION', 'WALK_IN']),
  relatedCallId: z.string().optional(),
  relatedLeadId: z.string().optional(),
  scheduledDate: z.coerce.date().optional(),
  scheduledSlot: z.string().optional(),
}).refine((data) => !data.customerProductIds?.length || new Set(data.customerProductIds).size === data.customerProductIds.length, {
  message: 'Each appliance can be added once',
  path: ['customerProductIds'],
});

export const bookingCheckoutSchema = createServiceRequestSchema;
export const bookingCheckoutConfirmSchema = z.object({
  orderId: z.string().regex(/^order_[A-Za-z0-9]+$/),
  paymentId: z.string().regex(/^pay_[A-Za-z0-9]+$/),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});

export const changeStatusSchema = z.object({
  toStatus: z.enum(SERVICE_REQUEST_STATUSES),
  reason: z.string().optional(),
  geo: z.object({ lat: z.number(), lng: z.number() }).optional(),
  idempotencyKey: z.string().optional(),
});

/** What goes with a choice of person, whichever button was pressed. */
const personChoiceShape = {
  technicianUserId: objectId.optional(),
  reason: z.string().trim().max(500).optional(),
  // "Send them anyway", for warnings only (dispatch/eligibility.ts).
  override: z.boolean().optional(),
  // Picked from the recommended list.
  recommended: z.boolean().optional(),
};

export const assignSchema = z.object({
  assigneeType: z.enum(ASSIGNEE_TYPES),
  assigneeId: z.string(),
  // RULE_ENGINE is accepted from old screens but kept as MANUAL: a person pressed the button.
  method: z.enum(['MANUAL', 'RULE_ENGINE', 'BYPASS']).default('MANUAL'),
  branchId: objectId.optional(),
  subBranchId: objectId.optional(),
  ...personChoiceShape,
});

export const reassignSchema = assignSchema;

export const dispatchSchema = z.object({
  assigneeType: z.enum(['EMPLOYEE', 'TEAM', 'VENDOR']),
  assigneeId: objectId,
  branchId: objectId,
  subBranchId: objectId.optional(),
  ...personChoiceShape,
});

export const cancelSchema = z.object({
  reason: z.string().min(1),
  // false when the office closes an old/test job: no "booking cancelled" message.
  notifyCustomer: z.boolean().optional(),
  // On whose wish; worked out from who presses the button when left out.
  cancelledBy: z.enum(CANCELLED_BY).optional(),
});

/** Steps the office may mark for the technician (officeStatus.service.ts). */
export const OFFICE_STEPS = ['ACCEPTED', 'EN_ROUTE', 'ARRIVED', 'WORK_STARTED', 'ON_HOLD', 'COMPLETED', 'CUSTOMER_UNAVAILABLE'] as const;

export const officeStatusSchema = z.object({
  to: z.enum(OFFICE_STEPS),
  reason: z.string().trim().min(2, 'Write why the office marks this').max(500),
  // What the technician says they collected (₹) is only noted; the payment is recorded under Finance.
  completion: z.object({ note: z.string().trim().min(2).max(1000), collected: z.number().nonnegative().max(10_000_000).optional() }).optional(),
}).refine((v) => v.to !== 'COMPLETED' || v.completion, { message: 'Write how you know the work is finished', path: ['completion', 'note'] });

// The field assignee asks the office to take back a job they already accepted.
export const quitDecisionSchema = z.object({
  decision: z.enum(['RELEASE', 'KEEP']),
  note: z.string().trim().max(300).optional(),
});

export const quitJobSchema = z.object({
  reason: z.string().trim().min(2, 'Tell the office why').max(300),
});

/** Who goes on a repeat visit and who pays; the office's choice, never the customer's. */
export const repeatVisitShape = {
  technician: z.enum(['SAME', 'DIFFERENT', 'LATER']).optional(),
  assigneeType: z.enum(['EMPLOYEE', 'VENDOR']).optional(),
  assigneeId: objectId.optional(),
  technicianUserId: objectId.optional(),
  billing: z.enum(BILLING_TYPES).optional(),
  override: z.boolean().optional(),
};

export const reopenSchema = z.object({
  reason: z.string().trim().min(1).max(1000),
  ...repeatVisitShape,
});

export const rescheduleSchema = z.object({
  scheduledDate: z.coerce.date(),
  scheduledSlot: z.string().min(1),
  reason: z.string().optional(),
});

export const submitFeedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  remarks: z.string().optional(),
});

export const verifyCompletionOtpSchema = z.object({
  otp: z.string().length(6, 'Enter the 6-digit OTP'),
});

const locationPointSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().nonnegative().optional(),
  recordedAt: z.coerce.date().optional(),
});

/** One position, or up to 200 kept while offline; with `points` a lat/lng beside it is the newest of them again. */
export const locationPingSchema = z.union([
  z.object({ points: z.array(locationPointSchema.extend({ recordedAt: z.coerce.date() })).min(1).max(200) }),
  locationPointSchema,
]);

export const listServiceRequestsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.string().optional(),
  status_in: z.string().optional(),
  branchId: z.string().optional(),
  assigneeId: z.string().optional(),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).optional(),
  customerId: z.string().optional(),
  q: z.string().optional(),
  sort: z.string().optional(),
  vertical: z.string().optional(),
  // Jobs whose technician asked the office to take them back.
  quitRequested: z.enum(['true', 'false']).optional(),
});
