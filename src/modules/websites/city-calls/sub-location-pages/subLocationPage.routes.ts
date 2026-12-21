import { NextFunction, Request, Response, Router } from 'express';
import { resolveActor } from '../../../../lib/actor';
import { paramAsString, sendSuccess } from '../../../../lib/apiResponse';
import { authMiddleware } from '../../../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../../../middleware/permission.middleware';
import { validate } from '../../../../middleware/validate.middleware';
import * as service from './subLocationPage.service';
import { createSubLocationPageSchema, updateSubLocationPageSchema } from './subLocationPage.validation';

// Admin → Blog Section (Add Sub Location Page / Sub Location Page List) and
// the website's citycalls.in/<location page>/<area> pages.
const router = Router();
const adminPath = '/websites/city-calls/sub-location-pages';
const publicPath = '/public/websites/city-calls/sub-location-pages';

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};

// Website
router.get(`${publicPath}/:parentSlug/:slug`, handle(async (req, res) => {
  const page = await service.getPublicSubLocationPage(paramAsString(req.params.parentSlug), paramAsString(req.params.slug));
  sendSuccess(res, page, 'Sub location page fetched successfully');
}));

// Admin
router.get(`${adminPath}/parent-options`, authMiddleware, requirePermission('marketing', 'view'), handle(async (_req, res) => {
  sendSuccess(res, await service.listParentOptions(), 'Location pages fetched successfully');
}));

router.get(adminPath, authMiddleware, requirePermission('marketing', 'view'), handle(async (_req, res) => {
  sendSuccess(res, await service.listAdminSubLocationPages(), 'Sub location pages fetched successfully');
}));

router.get(`${adminPath}/:id`, authMiddleware, requirePermission('marketing', 'view'), handle(async (req, res) => {
  sendSuccess(res, await service.getAdminSubLocationPage(paramAsString(req.params.id)), 'Sub location page fetched successfully');
}));

router.post(
  adminPath,
  authMiddleware,
  requirePermission('marketing', 'edit'),
  validate(createSubLocationPageSchema),
  handle(async (req, res) => {
    const actor = await resolveActor(req.user?.sub);
    sendSuccess(res, await service.createSubLocationPage(req.body, actor), 'Sub location page created successfully', null, 201);
  })
);

router.patch(
  `${adminPath}/:id`,
  authMiddleware,
  requirePermission('marketing', 'edit'),
  validate(updateSubLocationPageSchema),
  handle(async (req, res) => {
    const actor = await resolveActor(req.user?.sub);
    sendSuccess(res, await service.updateSubLocationPage(paramAsString(req.params.id), req.body, actor), 'Sub location page updated successfully');
  })
);

router.delete(`${adminPath}/:id`, authMiddleware, requirePermission('marketing', 'edit'), handle(async (req, res) => {
  await service.deleteSubLocationPage(paramAsString(req.params.id));
  sendSuccess(res, null, 'Sub location page deleted successfully');
}));

export default router;
