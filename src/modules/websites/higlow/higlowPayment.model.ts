import { Document, Schema, model } from 'mongoose';
import type { CreateHiGlowBookingInput } from './higlowBookings.validation';

// What the booking costs, worked out on the server from the HiGlow menu.
export interface HiGlowQuote {
  serviceSlug: string;
  serviceName: string;
  categoryName: string;
  duration: number;
  total: number;
  // Home-visit-only service ("Salon at Home").
  atHome?: boolean;
}

// One Razorpay order for an online-paid HiGlow booking. The booking becomes
// a call in Admin → HiGlow Call Section as soon as the order is made
// (payment "Not completed"), so an abandoned checkout is still a lead to call
// back; Checkout's result then marks it PAID or FAILED.
export const HIGLOW_PAYMENT_STATUSES = ['CREATED', 'PAID', 'FAILED'] as const;
export type HiGlowPaymentStatus = (typeof HIGLOW_PAYMENT_STATUSES)[number];

export interface IHiGlowPayment extends Document {
  razorpayOrderId: string;
  amountPaise: number;
  status: HiGlowPaymentStatus;
  quote: HiGlowQuote;
  booking: CreateHiGlowBookingInput;
  razorpayPaymentId?: string;
  paidAt?: Date;
  failureReason?: string;
  registrationId: string;
  registrationNo: string;
  createdAt: Date;
  updatedAt: Date;
}

const higlowPaymentSchema = new Schema<IHiGlowPayment>(
  {
    razorpayOrderId: { type: String, required: true, unique: true },
    amountPaise: { type: Number, required: true, min: 100 },
    status: { type: String, enum: HIGLOW_PAYMENT_STATUSES, default: 'CREATED' },
    quote: { type: Schema.Types.Mixed, required: true },
    booking: { type: Schema.Types.Mixed, required: true },
    razorpayPaymentId: { type: String, trim: true },
    paidAt: { type: Date },
    failureReason: { type: String, trim: true, maxlength: 300 },
    registrationId: { type: String, required: true, trim: true },
    registrationNo: { type: String, required: true, trim: true },
  },
  { timestamps: true }
);

export const HiGlowPaymentModel = model<IHiGlowPayment>('HiGlowPayment', higlowPaymentSchema, 'higlowPayments');
