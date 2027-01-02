import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { ForbiddenError, UnauthorizedError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import type { DataScope } from '../users/users.types';
import * as bridge from './callBridge.service';
import * as cancellations from './cancellationRequests.service';
import { mayWrite, officeOnly, superAdminOnly, viewerOf } from './requestAccess';
import { deleteBookings } from './requestDelete.service';
import * as requests from './requestList.service';
import { CALL_STAGES, REQUEST_GROUPS } from './requestStatus';
import { addNote, getTimeline } from './timeline.service';

// The customer workspace (Customer Section → All Customers): every request
// from the websites, the app and the CRM in one list, turning a call into a
// job, a customer's whole history, and cancellation requests. Mounted before
// the older /customer-profiles routes, whose /:key would otherwise swallow
// these paths.
const router = Router();
const REQUESTS = '/customer-profiles/requests';
bridge.followJobSaves();

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};
const signedIn = (req: ScopedRequest): { user: AccessTokenPayload; scope: DataScope } => {
  if (!req.user || !req.scope) throw new UnauthorizedError();
  return { user: req.user, scope: req.scope };
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date');
const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'Not a valid id');
const idParam = z.object({ id: objectId });

const filterFields = {
  q: z.string().trim().max(100).optional(),
  source: z.enum(requests.REQUEST_SOURCES).optional(),
  brand: z.enum(requests.REQUEST_BRANDS).optional(),
  status: z.enum(REQUEST_GROUPS).optional(),
  stage: z.enum(CALL_STAGES).optional(),
  assigned: z.enum(['yes', 'no']).optional(),
  from: day.optional(),
  to: day.optional(),
  businessCategory: z.string().trim().max(60).optional(),
  view: z.enum(requests.REQUEST_VIEWS).optional(),
  customer: z.string().trim().max(20).optional(),
};
const validRange = (v: { from?: string; to?: string }) => !v.from || !v.to || v.from <= v.to;
const rangeError = { message: 'From date must be on or before the To date', path: ['to'] };
export const requestCountsQuerySchema = z.object(filterFields).refine(validRange, rangeError);
export const requestListQuerySchema = z.object({
  ...filterFields,
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).refine(validRange, rangeError);

export const convertSchema = z.object({
  serviceId: objectId,
  scheduledDate: z.coerce.date().optional(),
  scheduledSlot: z.string().trim().min(1).max(40).optional(),
  address: z.object({
    line1: z.string().trim().min(3, 'Write the full address').max(300),
    line2: z.string().trim().max(200).optional(),
    landmark: z.string().trim().max(200).optional(),
    city: z.string().trim().min(2).max(80),
    state: z.string().trim().min(2).max(80),
    pinCode: z.string().trim().regex(/^\d{6}$/, 'Pincode must be 6 digits'),
  }).optional(),
  rememberService: z.boolean().optional(),
  optionKey: z.string().trim().max(60).optional(),
  hours: z.number().int().min(1).max(16).optional(),
  helpers: z.number().int().min(1).max(4).optional(),
  quantity: z.number().int().min(1).max(10).optional(),
}).refine((v) => Boolean(v.scheduledDate) === Boolean(v.scheduledSlot), { message: 'Choose both date and time slot', path: ['scheduledSlot'] });

export const noteSchema = z.object({
  note: z.string().trim().min(1, 'Please write a note').max(1000),
  requestKey: z.string().regex(/^(job|registration):[a-f0-9]{24}$/i).optional(),
}).strict();

export const timelineQuerySchema = z.object({
  before: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const cancellationRequestSchema = z.object({ reason: z.string().trim().min(3, 'Please give a reason').max(500) }).strict();
export const cancellationDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  note: z.string().trim().min(3, 'Please write a short note').max(500),
}).strict();

const canView = [authMiddleware, requirePermission('customers', 'view'), officeOnly];
const canEdit = [authMiddleware, requirePermission('customers', 'edit'), officeOnly];

// ── Requests ───────────────────────────────────────────────────────────────

router.get(REQUESTS, ...canView, validate(requestListQuerySchema, 'query'), handle(async (req, res) => {
  const params = req.query as unknown as z.infer<typeof requestListQuerySchema>;
  const { items, meta } = await requests.listRequests(params, viewerOf(req));
  sendSuccess(res, items, 'Requests fetched successfully', meta);
}));

// Numbers on the quick filters, for the same search, dates and source as the list.
router.get(`${REQUESTS}/summary`, ...canView, validate(requestCountsQuerySchema, 'query'), handle(async (req, res) => {
  const filters = req.query as unknown as z.infer<typeof requestCountsQuerySchema>;
  sendSuccess(res, await requests.countRequestViews(filters, viewerOf(req)), 'Request counts fetched successfully');
}));

// Numbers on All Bookings' brand tabs (CityCalls / HiGlow / ClapPro) and "Came from" pills.
router.get(`${REQUESTS}/origin-summary`, ...canView, validate(requestCountsQuerySchema, 'query'), handle(async (req, res) => {
  const filters = req.query as unknown as z.infer<typeof requestCountsQuerySchema>;
  sendSuccess(res, await requests.countRequestOrigins(filters, viewerOf(req)), 'Booking counts fetched successfully');
}));

// All Bookings → select → Delete (Super Admin). A job with a payment, invoice or estimate is kept.
const bulkDeleteSchema = z.object({
  keys: z.array(z.string().regex(/^(job|registration):[a-f0-9]{24}$/i, 'Not a booking')).min(1).max(500),
}).strict();
router.post(`${REQUESTS}/bulk-delete`, ...canEdit, superAdminOnly, validate(bulkDeleteSchema), handle(async (req, res) => {
  const { user } = signedIn(req);
  const { keys } = req.body as z.infer<typeof bulkDeleteSchema>;
  const result = await deleteBookings(keys, user);
  sendSuccess(res, result, `${result.deleted} booking${result.deleted === 1 ? '' : 's'} deleted`);
}));

router.get(`${REQUESTS}/settings`, ...canView, handle(async (_req, res) => {
  sendSuccess(res, await bridge.getWorkspaceSettings(), 'Settings fetched successfully');
}));
router.put(`${REQUESTS}/settings`, authMiddleware, requirePermission('config', 'manageSettings'), officeOnly, validate(z.object({ autoConvert: z.boolean() }).strict()), handle(async (req, res) => {
  sendSuccess(res, await bridge.saveWorkspaceSettings(req.body as { autoConvert: boolean }, signedIn(req).user), 'Settings saved');
}));

// Suggested service, branch, address and asked-for time, to open the form filled in.
router.get(`${REQUESTS}/registration/:id/convert`, ...canView, validate(idParam, 'params'), validate(z.object({ serviceId: objectId.optional() }), 'query'), handle(async (req, res) => {
  const id = paramAsString(req.params.id);
  await requests.assertCallVisible(id, viewerOf(req));
  sendSuccess(res, await bridge.conversionPreview(id, req.query.serviceId as string | undefined), 'Call details fetched successfully');
}));

router.post(`${REQUESTS}/registration/:id/convert`, ...canEdit, validate(idParam, 'params'), validate(convertSchema), handle(async (req, res) => {
  const viewer = viewerOf(req);
  if (!mayWrite(viewer, 'serviceRequests', 'create', '/customer-profiles')) throw new ForbiddenError('You do not have permission to make jobs');
  const id = paramAsString(req.params.id);
  await requests.assertCallVisible(id, viewer);
  const { job, created, scheduleNote } = await bridge.convertCall(id, req.body as z.infer<typeof convertSchema>, viewer.user);
  const message = !created ? `This call already has job ${job.number}` : scheduleNote ? `Job ${job.number} made. ${scheduleNote}` : `Job ${job.number} made`;
  sendSuccess(res, job, message, null, created ? 201 : 200);
}));

// One row again, after something was done to it.
router.get(`${REQUESTS}/:key`, ...canView, handle(async (req, res) => {
  sendSuccess(res, await requests.getRequestRow(paramAsString(req.params.key), viewerOf(req)), 'Request fetched successfully');
}));

// ── A customer's history and notes ─────────────────────────────────────────

router.get('/customer-profiles/:key/timeline', ...canView, validate(timelineQuerySchema, 'query'), handle(async (req, res) => {
  const params = req.query as unknown as z.infer<typeof timelineQuerySchema>;
  sendSuccess(res, await getTimeline(paramAsString(req.params.key), params, viewerOf(req)), 'Timeline fetched successfully');
}));

router.post('/customer-profiles/:key/notes', ...canEdit, validate(noteSchema), handle(async (req, res) => {
  const { note, requestKey } = req.body as z.infer<typeof noteSchema>;
  // Also makes sure they may see the request the note is about.
  const row = requestKey ? await requests.getRequestRow(requestKey, viewerOf(req)) : null;
  await addNote(paramAsString(req.params.key), { note, ...(row ? { request: { key: row.key, number: row.number } } : {}) }, signedIn(req).user);
  sendSuccess(res, null, 'Note added', null, 201);
}));

// ── Cancellation requests ──────────────────────────────────────────────────
// Asked by the customer or the technician in the apps (or noted by the office
// for them), answered by the office. Same access rule as "Quit job".

const JOB_CANCELLATION = '/service-requests/:id/cancellation-request';

router.get(JOB_CANCELLATION, authMiddleware, requirePermission('serviceRequests', 'view'), validate(idParam, 'params'), handle(async (req, res) => {
  const { user, scope } = signedIn(req);
  sendSuccess(res, await cancellations.latestCancellationRequest(paramAsString(req.params.id), scope, user), 'Cancellation request fetched successfully');
}));

router.post(JOB_CANCELLATION, authMiddleware, requirePermission('serviceRequests', 'view'), validate(idParam, 'params'), validate(cancellationRequestSchema), handle(async (req, res) => {
  const { user, scope } = signedIn(req);
  const { request, created } = await cancellations.requestCancellation(paramAsString(req.params.id), req.body.reason, scope, user);
  sendSuccess(res, request, created ? 'Cancellation request sent to the office' : 'The office already has this request', null, created ? 201 : 200);
}));

router.post(`${JOB_CANCELLATION}/decision`, authMiddleware, requirePermission('serviceRequests', 'edit'), validate(idParam, 'params'), validate(cancellationDecisionSchema), handle(async (req, res) => {
  const { user, scope } = signedIn(req);
  const { decision, note } = req.body as z.infer<typeof cancellationDecisionSchema>;
  const request = await cancellations.decideCancellation(paramAsString(req.params.id), decision, note, scope, user);
  sendSuccess(res, request, decision === 'APPROVE' ? 'Booking cancelled' : 'Request turned down, the booking goes on');
}));

export default router;
