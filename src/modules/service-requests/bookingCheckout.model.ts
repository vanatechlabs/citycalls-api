import { Schema, Types, model } from 'mongoose';
import { BookingPrice } from '../catalog/servicePricing';

export const BOOKING_CHECKOUT_STATUSES = ['PENDING', 'PAID', 'BOOKED', 'REVIEW', 'RESOLVED'] as const;
export const CHECKOUT_RESOLUTIONS = ['BOOKED_MANUALLY', 'REFUNDED', 'OTHER'] as const;
export type BookingCheckoutStatus = (typeof BOOKING_CHECKOUT_STATUSES)[number];

/**
 * A fixed-price booking paid online before the job exists.
 * PENDING → Razorpay order created, waiting for the customer to pay.
 * PAID    → payment captured and verified; the booking is being created.
 * BOOKED  → service request created with the prepayment attached.
 * REVIEW  → money captured but the booking could not be made (slot gone,
 *           service switched off…); the office must confirm or refund.
 * RESOLVED → the office handled a REVIEW by hand (booked it or refunded).
 */
export interface IBookingCheckout {
  _id: Types.ObjectId;
  customerUserId: string;
  customerId: Types.ObjectId;
  bookingAttemptId: string;
  orderId: string;
  amountPaise: number;
  status: BookingCheckoutStatus;
  payload: Record<string, unknown>;
  bookingPrice: BookingPrice;
  paymentId?: string;
  paidAt?: Date;
  serviceRequestId?: Types.ObjectId;
  lastError?: string;
  resolution?: { outcome: (typeof CHECKOUT_RESOLUTIONS)[number]; note: string; by: string; at: Date };
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<IBookingCheckout>({
  customerUserId: { type: String, required: true },
  customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
  bookingAttemptId: { type: String, required: true },
  orderId: { type: String, required: true, unique: true },
  amountPaise: { type: Number, required: true, min: 1 },
  status: { type: String, enum: BOOKING_CHECKOUT_STATUSES, default: 'PENDING', index: true },
  payload: { type: Schema.Types.Mixed, required: true },
  bookingPrice: { type: Schema.Types.Mixed, required: true },
  paymentId: String,
  paidAt: Date,
  serviceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest' },
  lastError: String,
  resolution: {
    type: new Schema({
      outcome: { type: String, enum: CHECKOUT_RESOLUTIONS, required: true },
      note: { type: String, required: true },
      by: { type: String, required: true },
      at: { type: Date, required: true },
    }, { _id: false }),
    default: undefined,
  },
}, { timestamps: true, minimize: false });
schema.index({ customerUserId: 1, bookingAttemptId: 1, createdAt: -1 });

export const BookingCheckoutModel = model<IBookingCheckout>('BookingCheckout', schema, 'bookingcheckouts');
