import { z } from 'zod';
import { SERVICE_REQUEST_STATUSES, ASSIGNEE_TYPES } from './serviceRequests.model';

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

export const assignSchema = z.object({
  assigneeType: z.enum(ASSIGNEE_TYPES),
  assigneeId: z.string(),
  method: z.enum(['MANUAL', 'RULE_ENGINE', 'BYPASS']).default('MANUAL'),
  reason: z.string().optional(),
});

export const reassignSchema = assignSchema;
const dispatchId = z.string().regex(/^[a-f0-9]{24}$/i);

export const dispatchSchema = z.object({
  assigneeType: z.enum(['EMPLOYEE', 'TEAM', 'VENDOR']),
  assigneeId: dispatchId,
  branchId: dispatchId,
  subBranchId: dispatchId.optional(),
});

export const cancelSchema = z.object({
  reason: z.string().min(1),
  // false when the office closes an old/test job: no "booking cancelled" message.
  notifyCustomer: z.boolean().optional(),
});

// The field assignee asks the office to take back a job they already accepted.
export const quitDecisionSchema = z.object({
  decision: z.enum(['RELEASE', 'KEEP']),
  note: z.string().trim().max(300).optional(),
});

export const quitJobSchema = z.object({
  reason: z.string().trim().min(2, 'Tell the office why').max(300),
});

export const reopenSchema = z.object({
  reason: z.string().min(1),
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

export const locationPingSchema = z.object({
  lat: z.number(),
  lng: z.number(),
});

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
