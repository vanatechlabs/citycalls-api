import { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../../lib/apiResponse';
import * as higlowBookingsService from './higlowBookings.service';
import { getHiGlowCatalog, getHiGlowCities } from './content/higlowContent.service';
import { HIGLOW_TIME_SLOTS } from './higlowBookings.validation';

// The bookable menu (active categories and services) — used by admin filters.
export async function listHiGlowServicesHandler(_req: Request, res: Response, next: NextFunction) {
  try {
    const categories = (await getHiGlowCatalog())
      .filter((c) => c.active)
      .map((c) => ({
        slug: c.slug,
        name: c.title,
        services: c.services.filter((s) => s.active).map(({ slug, name, price, duration, atHome }) => ({ slug, name, price, duration, atHome })),
      }));
    sendSuccess(res, { categories, timeSlots: HIGLOW_TIME_SLOTS, cities: await getHiGlowCities() }, 'Services fetched successfully');
  } catch (error) {
    next(error);
  }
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
