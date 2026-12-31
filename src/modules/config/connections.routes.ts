import { NextFunction, Response, Router } from 'express';
import { z } from 'zod';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { ForbiddenError } from '../../lib/errors';
import { authMiddleware } from '../../middleware/auth.middleware';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import { connectionsView, saveConnection } from './connections.service';

const router = Router();
// Server secrets: nobody but a Super Admin, whatever a role grants.
const superAdminOnly = (req: ScopedRequest, _res: Response, next: NextFunction) => next(req.user?.role === 'SUPER_ADMIN' ? undefined : new ForbiddenError('Only a Super Admin can see or change these settings'));
const bodySchema = z.object({ version: z.number().int().min(0), values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])) }).strict();

router.get('/connections', authMiddleware, superAdminOnly, async (_req, res, next) => {
  try { sendSuccess(res, await connectionsView(), 'Connections'); } catch (error) { next(error); }
});
router.put('/connections/:key', authMiddleware, superAdminOnly, validate(bodySchema), async (req: ScopedRequest, res, next) => {
  try { sendSuccess(res, await saveConnection(paramAsString(req.params.key), req.body, req.user!), 'Settings saved'); } catch (error) { next(error); }
});
export default router;
