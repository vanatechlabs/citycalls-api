import { NextFunction, Request, Response, Router } from 'express';
import { resolveActor } from '../../../lib/actor';
import { sendSuccess } from '../../../lib/apiResponse';
import { authMiddleware } from '../../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../../middleware/permission.middleware';
import { validate } from '../../../middleware/validate.middleware';
import { adminEffectsSchema, getAdminEffects, updateAdminEffects } from './adminEffects';

// The admin sidebar's festive effects. Every signed-in admin reads them (the
// sidebar draws them); changing them is a system setting.
const router = Router();
const path = '/admin-effects';

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};

router.get(path, authMiddleware, handle(async (_req, res) => {
  sendSuccess(res, await getAdminEffects(), 'Sidebar effects fetched');
}));

router.put(
  path,
  authMiddleware,
  requirePermission('config', 'manageSettings'),
  validate(adminEffectsSchema),
  handle(async (req, res) => {
    const actor = await resolveActor(req.user?.sub);
    sendSuccess(res, await updateAdminEffects(req.body, actor), 'Sidebar effects saved');
  })
);

export default router;
