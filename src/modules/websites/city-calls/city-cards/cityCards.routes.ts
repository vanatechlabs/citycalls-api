import { NextFunction, Request, Response, Router } from 'express';
import { resolveActor } from '../../../../lib/actor';
import { sendSuccess } from '../../../../lib/apiResponse';
import { authMiddleware } from '../../../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../../../middleware/permission.middleware';
import { validate } from '../../../../middleware/validate.middleware';
import * as service from './cityCards.service';
import { cityCardsSchema, createCityPagesSchema } from './cityCards.validation';

// Admin → Blog Section → City Cards: the "… in your city" photo cards on the
// website's Home Appliance service pages.
const router = Router();
const adminPath = '/websites/city-calls/city-cards';

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};

// Website
router.get('/public/websites/city-calls/city-cards', handle(async (_req, res) => {
  sendSuccess(res, await service.getPublicCityCards(), 'City cards fetched successfully');
}));

// Admin
router.get(adminPath, authMiddleware, requirePermission('marketing', 'view'), handle(async (_req, res) => {
  sendSuccess(res, await service.getCityCards(), 'City cards fetched successfully');
}));

router.put(adminPath, authMiddleware, requirePermission('marketing', 'edit'), validate(cityCardsSchema), handle(async (req, res) => {
  const actor = await resolveActor(req.user?.sub);
  sendSuccess(res, await service.updateCityCards(req.body, actor), 'City cards saved successfully');
}));

router.post(`${adminPath}/create-pages`, authMiddleware, requirePermission('marketing', 'edit'), validate(createCityPagesSchema), handle(async (req, res) => {
  const actor = await resolveActor(req.user?.sub);
  sendSuccess(res, await service.createMissingCityPages(req.body.city, actor), 'City pages created successfully', null, 201);
}));

export default router;
