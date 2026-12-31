import { NextFunction, Response, Router } from 'express';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { UnauthorizedError } from '../../lib/errors';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { publicApiRateLimit } from '../../middleware/rateLimit.middleware';
import { validate } from '../../middleware/validate.middleware';
import { publicTimeSlots } from './bookSlot';
import * as service from './timeSlots.service';
import { createBlockSchema, createTimeSlotSchema, publicTimeSlotsQuerySchema, reorderSchema, slotBlockIdSchema, slotIdSchema, updateTimeSlotSchema, usageQuerySchema } from './timeSlots.validation';

// Masters → Time Slots. The records are the APPOINTMENT_SLOT masters, so the
// rights are the ones the Masters page already uses.
const router = Router();
const base = '/time-slots';
const canView = [authMiddleware, requirePermission('config', 'view')];
const canEdit = [authMiddleware, requirePermission('config', 'manageSettings')];

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try { await fn(req, res); } catch (error) { next(error); }
};
function actorOf(req: ScopedRequest) {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}

// The website's booking form: which times are still open. Checked again when the form is sent.
router.get(`/public${base}`, publicApiRateLimit, validate(publicTimeSlotsQuerySchema, 'query'), handle(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  sendSuccess(res, await publicTimeSlots(req.query as unknown as Parameters<typeof publicTimeSlots>[0]), 'Time slots fetched successfully');
}));

router.get(base, ...canView, handle(async (_req, res) => {
  sendSuccess(res, await service.listTimeSlots(), 'Time slots fetched successfully');
}));
router.get(`${base}/usage`, ...canView, validate(usageQuerySchema, 'query'), handle(async (req, res) => {
  const { date, branchId } = req.query as { date: string; branchId?: string };
  sendSuccess(res, await service.slotUsage(date, branchId), 'Bookings per time slot fetched successfully');
}));
router.post(base, ...canEdit, validate(createTimeSlotSchema), handle(async (req, res) => {
  sendSuccess(res, await service.createTimeSlot(req.body, actorOf(req)), 'Time slot added', null, 201);
}));
router.post(`${base}/reorder`, ...canEdit, validate(reorderSchema), handle(async (req, res) => {
  sendSuccess(res, await service.reorderTimeSlots(req.body.ids, actorOf(req)), 'Order saved');
}));
router.patch(`${base}/:id`, ...canEdit, validate(slotIdSchema, 'params'), validate(updateTimeSlotSchema), handle(async (req, res) => {
  sendSuccess(res, await service.updateTimeSlot(paramAsString(req.params.id), req.body, actorOf(req)), 'Time slot saved');
}));
router.delete(`${base}/:id`, ...canEdit, validate(slotIdSchema, 'params'), handle(async (req, res) => {
  await service.deleteTimeSlot(paramAsString(req.params.id), actorOf(req));
  sendSuccess(res, null, 'Time slot deleted');
}));

router.post(`${base}/:id/blocks`, ...canEdit, validate(slotIdSchema, 'params'), validate(createBlockSchema), handle(async (req, res) => {
  sendSuccess(res, await service.addBlock(paramAsString(req.params.id), req.body, actorOf(req)), 'Time slot closed for that period', null, 201);
}));
// Opening a slot again is everyday work, so it isn't a DELETE (those are for Super Admin only).
router.post(`${base}/:id/blocks/:blockId/end`, ...canEdit, validate(slotBlockIdSchema, 'params'), handle(async (req, res) => {
  sendSuccess(res, await service.endBlock(paramAsString(req.params.id), paramAsString(req.params.blockId), actorOf(req), false), 'Time slot is open again');
}));
router.delete(`${base}/:id/blocks/:blockId`, ...canEdit, validate(slotBlockIdSchema, 'params'), handle(async (req, res) => {
  sendSuccess(res, await service.endBlock(paramAsString(req.params.id), paramAsString(req.params.blockId), actorOf(req), true), 'Closed period removed');
}));

export default router;
