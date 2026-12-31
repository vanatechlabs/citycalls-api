import { NextFunction, Response, Router } from 'express';
import { z } from 'zod';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { UnauthorizedError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import { PARTNER_KINDS, PartnerKind } from './partnerNumbers';
import { companyPerformance, listPartnerPerformance, myPerformance, partnerPerformance, PerformanceQuery, SORT_KEYS } from './performance.service';

const router = Router();
const id = z.string().regex(/^[a-f0-9]{24}$/i);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Write the date as YYYY-MM-DD').transform((value) => new Date(`${value}T00:00:00+05:30`)).refine((date) => !Number.isNaN(date.getTime()), 'This date does not exist');
const kind = z.string().transform((value) => value.toUpperCase()).pipe(z.enum(PARTNER_KINDS));

const periodShape = { from: day.optional(), to: day.optional() };
const inOrder = (v: { from?: Date; to?: Date }) => !v.from || !v.to || v.from <= v.to;
const wrongOrder = { message: 'The first day must not be after the last day', path: ['to'] };
const periodSchema = z.object(periodShape).refine(inOrder, wrongOrder);
const oneShape = { ...periodShape, businessCategory: z.string().trim().min(1).max(80).optional(), branchId: id.optional() };
const listSchema = z.object({
  ...oneShape, teamId: id.optional(), partnerType: kind.optional(), vendorId: id.optional(), q: z.string().trim().max(60).optional(),
  sort: z.enum(SORT_KEYS).optional(), dir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(500).default(25),
}).refine(inOrder, wrongOrder);

const answer = (work: (req: ScopedRequest, user: AccessTokenPayload) => Promise<{ data: unknown; meta?: Parameters<typeof sendSuccess>[3] }>) => async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { data, meta } = await work(req, req.user);
    sendSuccess(res, data, 'Performance', meta ?? null);
  } catch (error) { next(error); }
};
const office = [authMiddleware, requirePermission('serviceRequests', 'assign')];

router.get('/performance/partners', ...office, validate(listSchema, 'query'), answer((req, user) => listPartnerPerformance(req.query as unknown as PerformanceQuery, req.scope!, user)));
router.get('/performance/partners/:kind/:id', ...office, validate(z.object({ kind, id }), 'params'), validate(z.object(oneShape).refine(inOrder, wrongOrder), 'query'),
  answer(async (req, user) => ({ data: await partnerPerformance(req.params.kind as PartnerKind, paramAsString(req.params.id), req.query as never, req.scope!, user) })));
// Field staff see only themselves, partner owners also their own technicians; the service checks who asks.
router.get('/performance/me', authMiddleware, validate(periodSchema, 'query'), answer(async (req, user) => ({ data: await myPerformance(req.query as never, user) })));
router.get('/performance/vendor', authMiddleware, validate(periodSchema, 'query'), answer(async (req, user) => ({ data: await companyPerformance(req.query as never, user) })));

export default router;
