import { NextFunction, Request, Response, Router } from 'express';
import { resolveActor } from '../../../../lib/actor';
import { paramAsString, sendSuccess } from '../../../../lib/apiResponse';
import { authMiddleware } from '../../../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../../../middleware/permission.middleware';
import { publicApiRateLimit } from '../../../../middleware/rateLimit.middleware';
import * as service from './higlowContent.service';

// Admin → Website Section → HiGlow: every section of the HiGlow website
// (higlow.in) — home page, services & prices, location pages, settings.
const router = Router();

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};

router.get('/public/websites/higlow/content', publicApiRateLimit, handle(async (_req, res) => {
  sendSuccess(res, await service.getHiGlowContent(), 'HiGlow content fetched successfully');
}));

router.get('/websites/higlow/content', authMiddleware, requirePermission('marketing', 'view'), handle(async (_req, res) => {
  sendSuccess(res, service.listHiGlowSections(), 'Sections fetched successfully');
}));

router.get('/websites/higlow/content/:section', authMiddleware, requirePermission('marketing', 'view'), handle(async (req, res) => {
  sendSuccess(res, await service.getHiGlowSection(paramAsString(req.params.section)), 'Section fetched successfully');
}));

router.put('/websites/higlow/content/:section', authMiddleware, requirePermission('marketing', 'edit'), handle(async (req, res) => {
  const actor = await resolveActor(req.user?.sub);
  sendSuccess(res, await service.updateHiGlowSection(paramAsString(req.params.section), req.body, actor), 'Section saved successfully');
}));

export default router;
