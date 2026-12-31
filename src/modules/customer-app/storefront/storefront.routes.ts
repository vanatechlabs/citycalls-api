import { NextFunction, Response, Router } from 'express';
import { authMiddleware } from '../../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../../middleware/permission.middleware';
import { validate } from '../../../middleware/validate.middleware';
import { paramAsString, sendSuccess } from '../../../lib/apiResponse';
import * as service from './storefront.service';
import { listAppCategories, saveAppCategories } from './appCategories.service';
import { saveAppCategoriesSchema } from './appCategories.validation';
import { UnauthorizedError } from '../../../lib/errors';
import { createThemeSchema, listThemesQuerySchema, updateStorefrontConfigSchema, updateThemeSchema } from './storefront.validation';

const router = Router();
const adminPath = '/customer-app/storefront';
const publicPath = '/public/customer-app/storefront';

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try { await fn(req, res); } catch (error) { next(error); }
};

// Phones cache this for a minute and may show a stale copy for a day while
// they refresh in the background, so the app opens instantly.
router.get(publicPath, handle(async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=86400');
  sendSuccess(res, await service.getPublicStorefront(), 'Storefront fetched successfully');
}));

router.get(`${adminPath}/config`, authMiddleware, requirePermission('marketing', 'view'), handle(async (_req, res) => {
  sendSuccess(res, await service.getStorefrontConfig(), 'Storefront fetched successfully');
}));
router.put(`${adminPath}/config`, authMiddleware, requirePermission('marketing', 'edit'), validate(updateStorefrontConfigSchema), handle(async (req, res) => {
  sendSuccess(res, await service.updateStorefrontConfig(req.body, req.user?.sub), 'Storefront saved');
}));

// The categories themselves are added and named in Masters; this is how they look in the app.
router.get(`${adminPath}/categories`, authMiddleware, requirePermission('marketing', 'view'), handle(async (_req, res) => {
  sendSuccess(res, await listAppCategories(), 'Categories fetched successfully');
}));
router.put(`${adminPath}/categories`, authMiddleware, requirePermission('marketing', 'edit'), validate(saveAppCategoriesSchema), handle(async (req, res) => {
  if (!req.user) throw new UnauthorizedError();
  sendSuccess(res, await saveAppCategories(req.body, req.user), 'Categories saved');
}));

router.get(`${adminPath}/themes`, authMiddleware, requirePermission('marketing', 'view'), validate(listThemesQuerySchema, 'query'), handle(async (req, res) => {
  sendSuccess(res, await service.listThemes(req.query as { status?: string }), 'Themes fetched successfully');
}));
router.get(`${adminPath}/themes/:id`, authMiddleware, requirePermission('marketing', 'view'), handle(async (req, res) => {
  sendSuccess(res, await service.getTheme(paramAsString(req.params.id)), 'Theme fetched successfully');
}));
router.post(`${adminPath}/themes`, authMiddleware, requirePermission('marketing', 'create'), validate(createThemeSchema), handle(async (req, res) => {
  sendSuccess(res, await service.createTheme(req.body, req.user?.sub), 'Theme created', null, 201);
}));
router.patch(`${adminPath}/themes/:id`, authMiddleware, requirePermission('marketing', 'edit'), validate(updateThemeSchema), handle(async (req, res) => {
  sendSuccess(res, await service.updateTheme(paramAsString(req.params.id), req.body, req.user?.sub), 'Theme saved');
}));
router.delete(`${adminPath}/themes/:id`, authMiddleware, requirePermission('marketing', 'edit'), handle(async (req, res) => {
  await service.deleteTheme(paramAsString(req.params.id));
  sendSuccess(res, null, 'Theme deleted');
}));

export default router;
