import { Router } from 'express';
import { validate } from '../../../middleware/validate.middleware';
import { publicApiRateLimit, publicBookingRateLimit } from '../../../middleware/rateLimit.middleware';
import * as controller from './higlowBookings.controller';
import { createHiGlowBookingSchema, higlowPaymentFailedSchema, verifyHiGlowPaymentSchema } from './higlowBookings.validation';

// HiGlow website (higlow.in) service menu and booking form — all public.
const router = Router();
const basePath = '/public/websites/higlow';

router.get(`${basePath}/services`, publicApiRateLimit, controller.listHiGlowServicesHandler);
router.post(`${basePath}/bookings`, publicBookingRateLimit, validate(createHiGlowBookingSchema), controller.createHiGlowBookingHandler);
router.post(`${basePath}/bookings/verify-payment`, publicApiRateLimit, validate(verifyHiGlowPaymentSchema), controller.confirmHiGlowPaymentHandler);
// Checkout's "payment failed" — keeps the call as a lead, marked failed.
router.post(`${basePath}/bookings/payment-failed`, publicApiRateLimit, validate(higlowPaymentFailedSchema), controller.higlowPaymentFailedHandler);

export default router;
