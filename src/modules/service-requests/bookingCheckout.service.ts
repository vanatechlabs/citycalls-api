import crypto from 'crypto';
import { createRazorpayOrder, razorpayCapture, razorpayGet, razorpayKeyId, verifyRazorpaySignature } from '../../lib/razorpayAdapter';
import { AppError, ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { isCustomerRole } from '../../lib/ownCustomerScope';
import * as customerService from '../customers/customers.service';
import { assertSlotAvailable } from '../appointment-slots/appointmentSlots.service';
import { getCheckoutSettings } from '../customer-app/storefront/storefront.service';
import { BookingCheckoutModel, CHECKOUT_RESOLUTIONS, IBookingCheckout } from './bookingCheckout.model';
import { CustomerModel } from '../customers/customers.model';
import { ServiceModel } from '../catalog/catalog.model';
import { ServiceRequestModel } from './serviceRequests.model';
import { BookingInput, createServiceRequest, prepareBooking } from './serviceRequests.service';

const REUSE_WINDOW_MS = 15 * 60000;
const REVIEW_MESSAGE = 'Payment received. Our team will confirm your booking shortly — please do not pay again.';

function checkoutPayload(checkout: Pick<IBookingCheckout, 'orderId' | 'amountPaise'>, description: string) {
  return { status: 'PENDING' as const, orderId: checkout.orderId, keyId: razorpayKeyId(), amount: checkout.amountPaise, currency: 'INR', name: 'CityCalls', description };
}

/**
 * Step 1 of paying for a fixed-price booking: re-quote on the server, check
 * the slot is still open, then open a Razorpay order for exactly that price.
 * The booking itself is only created once the payment is verified.
 */
export async function createBookingCheckout(body: Record<string, unknown>, actor: AccessTokenPayload) {
  if (!isCustomerRole(actor.role)) throw new ForbiddenError('Online booking payment needs a customer account');
  if (body.source !== 'CUSTOMER_APP') throw new ForbiddenError('Online booking payment is only for app bookings');
  if (typeof body.bookingAttemptId !== 'string') throw new ConflictError('Missing booking reference. Please try again.', 'BOOKING_ATTEMPT_REQUIRED');
  if (!(await getCheckoutSettings()).onlinePayment) throw new ConflictError('Online payment is switched off right now. Please choose pay after service.', 'ONLINE_PAYMENT_OFF');
  const customer = await customerService.findOrCreateOwnCustomer(actor.sub);
  if (body.customerId && String(body.customerId) !== customer.id) throw new ForbiddenError('Customer app bookings can only be created for the signed-in user');
  const data = { ...body, customerId: customer.id } as unknown as BookingInput;
  const bookingAttemptId = body.bookingAttemptId;

  const booked = await ServiceRequestModel.findOne({ customerId: customer._id, bookingAttemptId }).select('_id number');
  if (booked) return { status: 'BOOKED' as const, serviceRequestId: booked.id, number: booked.number };

  const { service, branch, bookingPrice, data: prepared } = await prepareBooking(data);
  if (!bookingPrice.prepayable) throw new ConflictError('This service is paid after the visit', 'NOT_PREPAYABLE');
  if (branch && prepared.scheduledDate && prepared.scheduledSlot) await assertSlotAvailable(branch._id.toString(), prepared.scheduledDate as Date, prepared.scheduledSlot as string);
  const amountPaise = Math.round(bookingPrice.total * 100);

  const active = await BookingCheckoutModel.findOne({ customerUserId: actor.sub, bookingAttemptId, status: 'PENDING', amountPaise, createdAt: { $gt: new Date(Date.now() - REUSE_WINDOW_MS) } }).sort({ createdAt: -1 });
  if (active) {
    await BookingCheckoutModel.updateOne({ _id: active._id }, { $set: { payload: prepared, bookingPrice } });
    return checkoutPayload(active, service.name);
  }
  const order = await createRazorpayOrder({ amountPaise, receipt: `bk_${crypto.randomBytes(10).toString('hex')}`, notes: { bookingAttemptId, serviceId: service.id } });
  const checkout = await BookingCheckoutModel.create({ customerUserId: actor.sub, customerId: customer._id, bookingAttemptId, orderId: order.id, amountPaise, payload: prepared, bookingPrice });
  return checkoutPayload(checkout, service.name);
}

/** Step 2: the app hands back Razorpay's signed result. */
export async function confirmBookingCheckout(input: { orderId: string; paymentId: string; signature: string }, actor: AccessTokenPayload) {
  const checkout = await BookingCheckoutModel.findOne({ orderId: input.orderId, customerUserId: actor.sub });
  if (!checkout) throw new NotFoundError('Checkout not found');
  if (!verifyRazorpaySignature(input.orderId, input.paymentId, input.signature)) throw new UnauthorizedError('Payment signature mismatch');
  return finalizeBookingCheckout(input.orderId, input.paymentId);
}

/**
 * Verifies the captured payment with Razorpay and creates the booking at the
 * price that was paid. Safe to call many times and from several places at
 * once (app confirm, webhook, recovery): the booking attempt id makes the job
 * unique, and captured money is never lost — it goes to REVIEW instead.
 */
export async function finalizeBookingCheckout(orderId: string, paymentId: string) {
  const checkout = await BookingCheckoutModel.findOne({ orderId });
  if (!checkout) throw new NotFoundError('Checkout not found');
  if (checkout.status === 'BOOKED') {
    const job = await ServiceRequestModel.findById(checkout.serviceRequestId).select('number');
    return { status: 'BOOKED' as const, serviceRequestId: checkout.serviceRequestId?.toString(), number: job?.number };
  }
  if (checkout.status === 'REVIEW' || checkout.status === 'RESOLVED') return { status: 'REVIEW' as const, message: REVIEW_MESSAGE };

  if (checkout.status === 'PENDING') {
    const paymentPath = `payments/${encodeURIComponent(paymentId)}`;
    let payment = await razorpayGet(paymentPath);
    if (payment.order_id !== orderId || payment.amount !== checkout.amountPaise || payment.currency !== 'INR') throw new ConflictError('Payment does not match this booking', 'PAYMENT_MISMATCH');
    // Automatic capture may be off on the Razorpay account: capture it here
    // (amount already checked) instead of leaving the money on hold.
    if (payment.status === 'authorized') {
      await razorpayCapture(paymentId, checkout.amountPaise);
      payment = await razorpayGet(paymentPath);
    }
    if (payment.status !== 'captured' || payment.captured !== true) return { status: 'PENDING' as const };
    await BookingCheckoutModel.updateOne({ _id: checkout._id, status: 'PENDING' }, { $set: { status: 'PAID', paymentId, paidAt: new Date() } });
  }
  const paid = await BookingCheckoutModel.findById(checkout._id);
  if (!paid?.paymentId) throw new ConflictError('Payment is still being verified', 'PAYMENT_PENDING');

  try {
    const sr = await createServiceRequest(
      { ...paid.payload, customerId: paid.customerId.toString(), bookingAttemptId: paid.bookingAttemptId, source: 'CUSTOMER_APP' } as unknown as BookingInput,
      { sub: paid.customerUserId, role: 'CUSTOMER' },
      {
        lockedPrice: paid.bookingPrice,
        prepayment: { provider: 'RAZORPAY', orderId, paymentId: paid.paymentId, amount: paid.amountPaise / 100, paidAt: paid.paidAt ?? new Date() },
      },
    );
    // The attempt already had a job (booked to pay after service, or paid by
    // another order): this money is extra. Keep it for the office to refund
    // or apply — never report it as a normal booking.
    if (sr.prepayment?.paymentId !== paid.paymentId) {
      const how = sr.prepayment ? `already paid by ${sr.prepayment.paymentId}` : 'set to pay after service';
      await BookingCheckoutModel.updateOne({ _id: paid._id, status: 'PAID' }, { $set: { status: 'REVIEW', serviceRequestId: sr._id, lastError: `Extra payment: booking ${sr.number} is ${how}. Refund this payment or apply it to that job.` } });
      return { status: 'REVIEW' as const, message: REVIEW_MESSAGE };
    }
    await BookingCheckoutModel.updateOne({ _id: paid._id }, { $set: { status: 'BOOKED', serviceRequestId: sr._id }, $unset: { lastError: 1 } });
    return { status: 'BOOKED' as const, serviceRequestId: sr.id, number: sr.number };
  } catch (error) {
    const businessProblem = error instanceof AppError && [404, 409].includes(error.statusCode);
    await BookingCheckoutModel.updateOne({ _id: paid._id, status: 'PAID' }, { $set: { status: businessProblem ? 'REVIEW' : 'PAID', lastError: error instanceof Error ? error.message : 'Booking creation pending' } });
    if (businessProblem) return { status: 'REVIEW' as const, message: REVIEW_MESSAGE };
    throw error;
  }
}

/** Status for the app after a dropped connection or app restart. */
export async function getBookingCheckout(orderId: string, actor: AccessTokenPayload) {
  const checkout = await BookingCheckoutModel.findOne({ orderId, customerUserId: actor.sub }).select('status serviceRequestId orderId amountPaise');
  if (!checkout) throw new NotFoundError('Checkout not found');
  if (checkout.status === 'PENDING') {
    const data = await razorpayGet(`orders/${encodeURIComponent(orderId)}/payments`);
    const captured = ((data.items ?? []) as { id: string; status: string }[]).find((payment) => payment.status === 'captured');
    if (captured) return finalizeBookingCheckout(orderId, captured.id);
  }
  // BOOKED goes through finalize too so the app gets the job number.
  if (checkout.status === 'PAID' || checkout.status === 'BOOKED') return finalizeBookingCheckout(orderId, '');
  const inReview = checkout.status === 'REVIEW' || checkout.status === 'RESOLVED';
  return { status: inReview ? 'REVIEW' : checkout.status, serviceRequestId: checkout.serviceRequestId?.toString(), ...(inReview ? { message: REVIEW_MESSAGE } : {}) };
}

/** Money captured but not yet booked, or bookings stuck after a crash. */
export async function recoverBookingCheckouts() {
  const stuck = await BookingCheckoutModel.find({ $or: [
    { status: 'PENDING', createdAt: { $gt: new Date(Date.now() - 2 * 86400000), $lt: new Date(Date.now() - 2 * 60000) } },
    { status: 'PAID' },
  ] }).limit(20);
  for (const checkout of stuck) {
    try {
      if (checkout.status === 'PAID') { await finalizeBookingCheckout(checkout.orderId, checkout.paymentId ?? ''); continue; }
      const data = await razorpayGet(`orders/${encodeURIComponent(checkout.orderId)}/payments`);
      const captured = ((data.items ?? []) as { id: string; status: string }[]).find((payment) => payment.status === 'captured');
      if (captured) await finalizeBookingCheckout(checkout.orderId, captured.id);
    } catch (error) {
      console.error('[booking-checkout-recovery]', checkout.orderId, error instanceof Error ? error.message : error);
    }
  }
}

/** Paid online but not booked: who paid, for what, and why it failed. */
export async function listBookingCheckoutReviews() {
  const rows = await BookingCheckoutModel.find({ status: 'REVIEW' }).sort({ updatedAt: -1 }).limit(100)
    .select('customerId orderId paymentId amountPaise paidAt lastError payload.serviceId payload.scheduledDate payload.scheduledSlot payload.addressSnapshot.city bookingPrice.option createdAt updatedAt').lean();
  const [customers, services] = await Promise.all([
    CustomerModel.find({ _id: { $in: rows.map((row) => row.customerId) } }).select('name contacts').lean(),
    ServiceModel.find({ _id: { $in: rows.map((row) => row.payload.serviceId).filter((id) => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)) } }).select('name').lean(),
  ]);
  const customerById = new Map(customers.map((c) => [c._id.toString(), c]));
  const serviceById = new Map(services.map((s) => [s._id.toString(), s.name]));
  return rows.map((row) => {
    const customer = customerById.get(row.customerId.toString());
    return {
      ...row,
      amount: row.amountPaise / 100,
      customer: customer ? { name: customer.name, mobile: (customer.contacts?.find((c) => c.isPrimary) ?? customer.contacts?.[0])?.mobile } : undefined,
      serviceName: serviceById.get(String(row.payload.serviceId)) ?? 'Service',
    };
  });
}

/** Try the booking again (after freeing a slot or picking a new time). */
export async function retryBookingCheckout(orderId: string, schedule: { scheduledDate?: Date; scheduledSlot?: string }) {
  const checkout = await BookingCheckoutModel.findOne({ orderId });
  if (!checkout) throw new NotFoundError('Checkout not found');
  if (checkout.status !== 'REVIEW') throw new ConflictError('Only payments waiting for review can be retried', 'NOT_IN_REVIEW');
  const payload = { ...checkout.payload };
  if (schedule.scheduledDate && schedule.scheduledSlot) {
    payload.scheduledDate = schedule.scheduledDate;
    payload.scheduledSlot = schedule.scheduledSlot;
  }
  const moved = await BookingCheckoutModel.updateOne({ _id: checkout._id, status: 'REVIEW' }, { $set: { status: 'PAID', payload } });
  if (!moved.modifiedCount) throw new ConflictError('Someone else is handling this payment', 'CHECKOUT_BUSY');
  return finalizeBookingCheckout(orderId, checkout.paymentId ?? '');
}

/** The office booked it by hand or refunded it in Razorpay. */
export async function resolveBookingCheckout(orderId: string, actor: AccessTokenPayload, input: { outcome: (typeof CHECKOUT_RESOLUTIONS)[number]; note: string }) {
  const updated = await BookingCheckoutModel.findOneAndUpdate(
    { orderId, status: 'REVIEW' },
    { $set: { status: 'RESOLVED', resolution: { outcome: input.outcome, note: input.note, by: actor.sub, at: new Date() } } },
    { new: true },
  );
  if (!updated) throw new ConflictError('Only payments waiting for review can be closed', 'NOT_IN_REVIEW');
  return { orderId: updated.orderId, status: updated.status, resolution: updated.resolution };
}
