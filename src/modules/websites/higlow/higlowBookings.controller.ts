import { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../../lib/apiResponse';
import * as higlowBookingsService from './higlowBookings.service';
import { publicHiGlowCatalog } from './higlowCatalog';
import { HIGLOW_CITIES, HIGLOW_TIME_SLOTS } from './higlowBookings.validation';

export function listHiGlowServicesHandler(_req: Request, res: Response) {
  sendSuccess(res, { categories: publicHiGlowCatalog(), timeSlots: HIGLOW_TIME_SLOTS, cities: HIGLOW_CITIES }, 'Services fetched successfully');
}

export async function createHiGlowBookingHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await higlowBookingsService.createHiGlowBooking(req.body);
    sendSuccess(res, result, result.paymentRequired ? 'Payment order created' : 'Booking received successfully', null, 201);
  } catch (error) {
    next(error);
  }
}

export async function confirmHiGlowPaymentHandler(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await higlowBookingsService.confirmHiGlowPayment(req.body), 'Payment confirmed and booking received');
  } catch (error) {
    next(error);
  }
}

export async function higlowPaymentFailedHandler(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await higlowBookingsService.markHiGlowPaymentFailed(req.body), 'Payment failure recorded');
  } catch (error) {
    next(error);
  }
}
