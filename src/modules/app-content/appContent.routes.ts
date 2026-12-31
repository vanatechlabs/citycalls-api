import { NextFunction, Response, Router } from 'express';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { NotFoundError, UnauthorizedError } from '../../lib/errors';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import {
  createTipSchema, createTipThemeSchema, reorderTipsSchema, saveTextsSchema, textsQuerySchema, tipSettingsSchema, updateTipSchema, updateTipThemeSchema,
} from './appContent.validation';
import type { TextApp } from './appTexts.registry';
import { changedTexts, listTexts, saveTexts } from './appTexts.service';
import { hostsOf } from './ownImages';
import * as tips from './tips.service';

// Tips, tip themes and editable texts of both phone apps.
const router = Router();

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try { await fn(req, res); } catch (error) { next(error); }
};
function userOf(req: ScopedRequest) {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}
function idOf(req: ScopedRequest) {
  const id = paramAsString(req.params.id);
  if (!/^[a-f\d]{24}$/i.test(id)) throw new NotFoundError('Not found');
  return id;
}
const may = (action: 'view' | 'create' | 'edit') => [authMiddleware, requirePermission('marketing', action)];

// Same caching as the storefront, which the app loads next to it.
router.get('/public/customer-app/content', handle(async (_req, res) => {
  const [shown, texts] = await Promise.all([tips.publicTips(), changedTexts('customer')]);
  res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=86400');
  sendSuccess(res, { ...shown, texts }, 'App content fetched successfully');
}));

router.get('/customer-app/tips/settings', may('view'), handle(async (_req, res) => {
  sendSuccess(res, await tips.getTipSettings(), 'Tip settings');
}));
router.put('/customer-app/tips/settings', may('edit'), validate(tipSettingsSchema), handle(async (req, res) => {
  sendSuccess(res, await tips.saveTipSettings(req.body, userOf(req)), 'Saved');
}));

router.get('/customer-app/tips', may('view'), handle(async (_req, res) => {
  sendSuccess(res, await tips.listTips(), 'Tips');
}));
router.post('/customer-app/tips', may('create'), validate(createTipSchema), handle(async (req, res) => {
  sendSuccess(res, await tips.createTip(req.body, userOf(req), hostsOf(req)), 'Tip added', null, 201);
}));
router.post('/customer-app/tips/reorder', may('edit'), validate(reorderTipsSchema), handle(async (req, res) => {
  sendSuccess(res, await tips.reorderTips(req.body.ids, userOf(req)), 'Order saved');
}));
router.patch('/customer-app/tips/:id', may('edit'), validate(updateTipSchema), handle(async (req, res) => {
  sendSuccess(res, await tips.updateTip(idOf(req), req.body, userOf(req), hostsOf(req)), 'Tip saved');
}));
// Deleting is for Super Admins only: superAdminDeleteGuard refuses everyone else first.
router.delete('/customer-app/tips/:id', may('edit'), handle(async (req, res) => {
  await tips.deleteTip(idOf(req), userOf(req));
  sendSuccess(res, null, 'Tip deleted');
}));

router.get('/customer-app/tip-themes', may('view'), handle(async (_req, res) => {
  sendSuccess(res, await tips.listTipThemes(), 'Tip themes');
}));
router.post('/customer-app/tip-themes', may('create'), validate(createTipThemeSchema), handle(async (req, res) => {
  sendSuccess(res, await tips.createTipTheme(req.body, userOf(req)), 'Theme added', null, 201);
}));
router.patch('/customer-app/tip-themes/:id', may('edit'), validate(updateTipThemeSchema), handle(async (req, res) => {
  sendSuccess(res, await tips.updateTipTheme(idOf(req), req.body, userOf(req)), 'Theme saved');
}));
router.delete('/customer-app/tip-themes/:id', may('edit'), handle(async (req, res) => {
  await tips.deleteTipTheme(idOf(req), userOf(req));
  sendSuccess(res, null, 'Theme deleted');
}));

router.get('/app-content/texts', may('view'), validate(textsQuerySchema, 'query'), handle(async (req, res) => {
  sendSuccess(res, await listTexts(req.query.app as TextApp), 'App texts');
}));
router.put('/app-content/texts', may('edit'), validate(textsQuerySchema, 'query'), validate(saveTextsSchema), handle(async (req, res) => {
  sendSuccess(res, await saveTexts(req.query.app as TextApp, req.body.texts, userOf(req)), 'Texts saved');
}));

export default router;
