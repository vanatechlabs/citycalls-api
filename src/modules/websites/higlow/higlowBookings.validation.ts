import { z } from 'zod';
import { HIGLOW_SERVICE_SLUGS, higlowServiceBySlug } from './higlowCatalog';

const optionalText = (max: number) => z.string().trim().max(max).optional();
const phoneSchema = z.string().trim().regex(/^\d{10}$/, 'Phone number must be 10 digits');
const orderIdSchema = z.string().trim().regex(/^order_[A-Za-z0-9]{6,40}$/, 'Invalid order');

// Bookings can be made from today up to this many days ahead.
export const HIGLOW_BOOKING_WINDOW_DAYS = 60;

// Salon hours are 10 AM – 9 PM, every day.
export const HIGLOW_TIME_SLOTS = [
  '10:00 AM - 12:00 PM',
  '12:00 PM - 02:00 PM',
  '02:00 PM - 04:00 PM',
  '04:00 PM - 06:00 PM',
  '06:00 PM - 08:00 PM',
  '08:00 PM - 09:00 PM',
] as const;

// Where the service happens: at the HiGlow salon, or at the customer's home.
export const HIGLOW_VISIT_TYPES = ['SALON', 'HOME'] as const;
export type HiGlowVisitType = (typeof HIGLOW_VISIT_TYPES)[number];

// Cities served for home visits (the salon is in Raj Nagar, Ghaziabad).
export const HIGLOW_CITIES = ['Ghaziabad', 'Noida', 'Greater Noida', 'Delhi'] as const;

export const HIGLOW_PAYMENT_MODES = ['ONLINE', 'AFTER_SERVICE'] as const;

// "2026-10-21" for the given moment, in India time.
export function istDateString(date: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
}

function isWithinBookingWindow(value: string, now = new Date()) {
  const latest = new Date(now.getTime() + HIGLOW_BOOKING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  return value >= istDateString(now) && value <= istDateString(latest);
}

export const createHiGlowBookingSchema = z.object({
  serviceSlug: z.enum(HIGLOW_SERVICE_SLUGS),
  visitType: z.enum(HIGLOW_VISIT_TYPES),
  fullName: z.string().trim().min(1, 'Please enter your name').max(120),
  email: z.string().trim().email('Please enter a valid email').max(160),
  phone: phoneSchema,
  altPhone: z.union([phoneSchema, z.literal('')]).optional(),
  // Needed for a home visit only.
  address: optionalText(300),
  pincode: z.union([z.string().trim().regex(/^\d{6}$/, 'Pincode must be 6 digits'), z.literal('')]).optional(),
  city: z.enum(HIGLOW_CITIES).optional(),
  preferredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date')
    .refine((value) => isWithinBookingWindow(value), `Pick a date within the next ${HIGLOW_BOOKING_WINDOW_DAYS} days`),
  timeSlot: z.enum(HIGLOW_TIME_SLOTS),
  instructions: optionalText(300),
  paymentMode: z.enum(HIGLOW_PAYMENT_MODES),
}).strict().superRefine((booking, ctx) => {
  const home = booking.visitType === 'HOME' || higlowServiceBySlug(booking.serviceSlug)?.atHome;
  if (!home) return;
  if (!booking.address) ctx.addIssue({ code: 'custom', path: ['address'], message: 'Please enter your address for the home visit' });
  if (!booking.pincode) ctx.addIssue({ code: 'custom', path: ['pincode'], message: 'Please enter your pincode' });
  if (!booking.city) ctx.addIssue({ code: 'custom', path: ['city'], message: 'Please choose your city' });
});

export type CreateHiGlowBookingInput = z.infer<typeof createHiGlowBookingSchema>;

export const verifyHiGlowPaymentSchema = z.object({
  razorpayOrderId: orderIdSchema,
  razorpayPaymentId: z.string().trim().regex(/^pay_[A-Za-z0-9]{6,40}$/, 'Invalid payment'),
  razorpaySignature: z.string().trim().regex(/^[a-f0-9]{64}$/, 'Invalid signature'),
}).strict();

export const higlowPaymentFailedSchema = z.object({
  razorpayOrderId: orderIdSchema,
  reason: z.string().trim().max(300).optional(),
}).strict();
