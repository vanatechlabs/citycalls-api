import { AppError, ConflictError, NotFoundError, ValidationError } from '../../../lib/errors';
import { createRazorpayOrder, razorpayKeyId, verifyRazorpaySignature } from '../../../lib/razorpayAdapter';
import { createHiGlowRegistration, setHiGlowPayment, updateHiGlowRegistration } from '../../registrations/registrations.service';
import type { RegistrationPayment } from '../../registrations/registration.model';
import { findHiGlowService, getHiGlowCities } from './content/higlowContent.service';
import { HiGlowPaymentModel, HiGlowQuote } from './higlowPayment.model';
import { CreateHiGlowBookingInput, HiGlowVisitType } from './higlowBookings.validation';

// The HiGlow salon — the call's address for a salon visit.
export const HIGLOW_SALON = {
  address: 'HiGlow Salon, Raj Nagar (salon visit)',
  pincode: '201002',
  city: 'Ghaziabad',
  state: 'Uttar Pradesh',
} as const;

const VISIT_LABEL: Record<HiGlowVisitType, string> = { SALON: 'At HiGlow salon', HOME: 'At home' };

// Priced here from the HiGlow menu (Admin → HiGlow → Services & Prices) —
// the website's prices are only a preview.
export async function quoteHiGlowBooking(serviceSlug: string): Promise<HiGlowQuote> {
  const found = await findHiGlowService(serviceSlug);
  if (!found) {
    throw new ValidationError([{ field: 'serviceSlug', code: 'SERVICE_UNAVAILABLE', message: 'This service is not available right now. Please choose another.' }]);
  }
  const { service, category } = found;
  return {
    serviceSlug: service.slug,
    serviceName: service.name,
    categoryName: category.title,
    duration: service.duration,
    total: service.price,
    ...(service.atHome && { atHome: true }),
  };
}

// Home-only services ("Salon at Home") are always a home visit.
const visitTypeOf = (booking: CreateHiGlowBookingInput, quote: HiGlowQuote): HiGlowVisitType =>
  quote.atHome ? 'HOME' : booking.visitType;

// A home visit needs an address in one of the cities we serve.
async function checkHomeVisit(booking: CreateHiGlowBookingInput, quote: HiGlowQuote) {
  if (visitTypeOf(booking, quote) !== 'HOME') return;
  const errors = [];
  if (!booking.address) errors.push({ field: 'address', code: 'REQUIRED', message: 'Please enter your address for the home visit' });
  if (!booking.pincode) errors.push({ field: 'pincode', code: 'REQUIRED', message: 'Please enter your pincode' });
  const cities = await getHiGlowCities();
  if (!booking.city || !cities.includes(booking.city)) {
    errors.push({ field: 'city', code: 'CITY_NOT_SERVED', message: `Please choose your city (${cities.join(', ')})` });
  }
  if (errors.length) throw new ValidationError(errors);
}

function paymentFor(quote: HiGlowQuote, payment: Pick<RegistrationPayment, 'mode' | 'status'> & Partial<RegistrationPayment>): RegistrationPayment {
  return {
    subtotal: quote.total,
    discount: 0,
    amount: quote.total,
    ...(payment.mode === 'ONLINE' && { gateway: 'RAZORPAY' as const }),
    updatedAt: new Date(),
    ...payment,
  };
}

// The booking as an admin call: the visit goes in its issues (and the
// WhatsApp), the menu details in extra details, the payment in its own section.
export function toHiGlowRegistration(booking: CreateHiGlowBookingInput, quote: HiGlowQuote, payment: RegistrationPayment) {
  const visitType = visitTypeOf(booking, quote);
  const home = visitType === 'HOME';
  const city = home ? booking.city ?? HIGLOW_SALON.city : HIGLOW_SALON.city;
  return {
    fullName: booking.fullName,
    email: booking.email,
    phone: booking.phone,
    altPhone: booking.altPhone || undefined,
    address: home ? booking.address ?? '' : HIGLOW_SALON.address,
    pincode: home ? booking.pincode ?? '' : HIGLOW_SALON.pincode,
    city,
    state: city === 'Delhi' ? 'Delhi' : HIGLOW_SALON.state,
    instructions: booking.instructions,
    serviceName: quote.serviceName,
    // HiGlow Call Section lists calls per category.
    serviceGroup: quote.categoryName,
    issues: [VISIT_LABEL[visitType]],
    issueDescription: `${quote.serviceName} (${quote.categoryName}) — ${VISIT_LABEL[visitType].toLowerCase()}`.slice(0, 500),
    // Midnight India time on the chosen day.
    preferredDate: new Date(`${booking.preferredDate}T00:00:00+05:30`),
    timeSlot: booking.timeSlot,
    extraDetails: [
      { label: 'Website', value: 'HiGlow (higlow.in)' },
      { label: 'Category', value: quote.categoryName },
      { label: 'Visit', value: VISIT_LABEL[visitType] },
      { label: 'Price', value: `₹${quote.total}` },
      { label: 'Duration', value: `About ${quote.duration} min` },
    ],
    payment,
  };
}

// An unpaid online booking from the same customer for the same service and
// slot, made in the last day: a retry updates that call instead of adding one.
const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
async function retriedCallId(booking: CreateHiGlowBookingInput) {
  const earlier = await HiGlowPaymentModel.findOne({
    status: { $in: ['CREATED', 'FAILED'] },
    'booking.phone': booking.phone,
    'booking.serviceSlug': booking.serviceSlug,
    'booking.preferredDate': booking.preferredDate,
    'booking.timeSlot': booking.timeSlot,
    createdAt: { $gte: new Date(Date.now() - RETRY_WINDOW_MS) },
  }).sort({ createdAt: -1 }).lean();
  return earlier?.registrationId;
}

export async function createHiGlowBooking(booking: CreateHiGlowBookingInput) {
  const quote = await quoteHiGlowBooking(booking.serviceSlug);
  await checkHomeVisit(booking, quote);

  if (booking.paymentMode === 'AFTER_SERVICE') {
    const call = await createHiGlowRegistration(
      toHiGlowRegistration(booking, quote, paymentFor(quote, { mode: 'AFTER_SERVICE', status: 'TO_COLLECT' }))
    );
    // Only what the thank-you screen needs.
    return { paymentRequired: false as const, quote, booking: { registrationNo: call.registrationNo, serviceName: call.serviceName, total: quote.total } };
  }

  const order = await createRazorpayOrder({
    amountPaise: quote.total * 100,
    receipt: `higlow_${Date.now().toString(36)}`,
    notes: { website: 'HiGlow', service: quote.serviceName, phone: booking.phone },
  });

  // The call is made now, payment "Not completed", so an abandoned checkout
  // is still a lead. No WhatsApp until it's paid.
  const data = toHiGlowRegistration(booking, quote, paymentFor(quote, { mode: 'ONLINE', status: 'PENDING', orderId: order.id }));
  const retryOf = await retriedCallId(booking);
  const call = retryOf
    ? await updateHiGlowRegistration(retryOf, data).catch(() => createHiGlowRegistration(data, { notify: false }))
    : await createHiGlowRegistration(data, { notify: false });

  await HiGlowPaymentModel.create({
    razorpayOrderId: order.id,
    amountPaise: order.amount,
    quote,
    booking,
    registrationId: call.id,
    registrationNo: call.registrationNo,
  });

  return {
    paymentRequired: true as const,
    quote,
    // Everything Razorpay Checkout needs on the website.
    checkout: {
      keyId: razorpayKeyId(),
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      description: `${quote.serviceName} · ${VISIT_LABEL[visitTypeOf(booking, quote)]}`,
      prefill: { name: booking.fullName, email: booking.email, contact: booking.phone },
    },
  };
}

export async function confirmHiGlowPayment(input: { razorpayOrderId: string; razorpayPaymentId: string; razorpaySignature: string }) {
  if (!verifyRazorpaySignature(input.razorpayOrderId, input.razorpayPaymentId, input.razorpaySignature)) {
    throw new AppError(400, 'We could not verify this payment. If money was deducted, please call us.', [
      { field: 'razorpaySignature', code: 'PAYMENT_VERIFICATION_FAILED', message: 'Payment signature mismatch' },
    ]);
  }

  // Claim the order atomically, so a double submit confirms it once. A
  // FAILED attempt can still succeed (Checkout lets the customer retry).
  const paidAt = new Date();
  const payment = await HiGlowPaymentModel.findOneAndUpdate(
    { razorpayOrderId: input.razorpayOrderId, status: { $in: ['CREATED', 'FAILED'] } },
    { $set: { status: 'PAID', razorpayPaymentId: input.razorpayPaymentId, paidAt }, $unset: { failureReason: '' } },
    { new: false }
  );

  if (!payment) {
    const existing = await HiGlowPaymentModel.findOne({ razorpayOrderId: input.razorpayOrderId }).lean();
    if (!existing) throw new NotFoundError('Payment order not found');
    if (existing.status === 'PAID') {
      return { registrationNo: existing.registrationNo, serviceName: existing.quote.serviceName, total: existing.quote.total };
    }
    throw new ConflictError('Your payment is being confirmed. Please wait a moment.', 'PAYMENT_IN_PROGRESS');
  }

  try {
    const call = await setHiGlowPayment(payment.registrationId, { status: 'PAID', paymentId: input.razorpayPaymentId, paidAt });
    return { registrationNo: call.registrationNo, serviceName: call.serviceName, total: payment.quote.total };
  } catch (error) {
    // Hand the order back so the website can retry confirming it.
    await HiGlowPaymentModel.updateOne({ _id: payment._id }, { $set: { status: payment.status } }).catch(() => undefined);
    throw error;
  }
}

// Checkout reported a failed payment: the call stays a lead, marked FAILED
// with the reason, unless it has already been paid.
export async function markHiGlowPaymentFailed(input: { razorpayOrderId: string; reason?: string }) {
  const reason = (input.reason?.trim() || 'Payment failed').slice(0, 300);
  const payment = await HiGlowPaymentModel.findOneAndUpdate(
    { razorpayOrderId: input.razorpayOrderId, status: { $in: ['CREATED', 'FAILED'] } },
    { $set: { status: 'FAILED', failureReason: reason } },
    { new: true }
  );
  if (payment) await setHiGlowPayment(payment.registrationId, { status: 'FAILED', failureReason: reason }).catch(() => undefined);
  return { recorded: Boolean(payment) };
}
