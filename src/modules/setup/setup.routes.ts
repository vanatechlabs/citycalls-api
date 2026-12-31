import { NextFunction, Response, Router } from 'express';
import { sendSuccess } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { ForbiddenError } from '../../lib/errors';
import { loadPermissionCache } from '../../lib/permissionCache';
import { loadStatusEngineCache } from '../../lib/statusEngine';
import { authMiddleware } from '../../middleware/auth.middleware';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { ALL_MIGRATIONS, pendingSetup, runMigrations } from '../../migrations';

// The one button that replaces the seed scripts. The dashboard shows it to a
// Super Admin only while `steps` isn't empty.
const router = Router();

// Long enough for ordinary steps; a slower one goes on in the background and
// the dashboard keeps asking for its state.
const ANSWER_WITHIN_MS = 20_000;

function superAdminOnly(req: ScopedRequest, _res: Response, next: NextFunction) {
  next(req.user?.role === 'SUPER_ADMIN' ? undefined : new ForbiddenError('Only a Super Admin can do the setup'));
}

router.get('/setup', authMiddleware, superAdminOnly, async (_req, res, next) => {
  try {
    sendSuccess(res, { steps: await pendingSetup(ALL_MIGRATIONS) }, 'Setup status');
  } catch (error) {
    next(error);
  }
});

router.post('/setup/run', authMiddleware, superAdminOnly, async (req: ScopedRequest, res, next) => {
  try {
    const ids = new Set((await pendingSetup(ALL_MIGRATIONS)).map((step) => step.id));
    // Pressing twice, or on two computers, is harmless: each step is taken by one run only.
    const run = runMigrations(ALL_MIGRATIONS.filter((migration) => ids.has(migration.id))).then(async (result) => {
      await Promise.all([loadPermissionCache(), loadStatusEngineCache()]);
      if (result.done.length || result.failed.length) {
        await logActivity({ entityType: 'Setup', entityId: req.user!.sub, user: req.user!, action: 'SETUP_RUN', module: 'config', newValue: result });
      }
    });
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([run, new Promise<void>((resolve) => { timer = setTimeout(resolve, ANSWER_WITHIN_MS); })]);
    clearTimeout(timer);
    run.catch((error) => console.error('[setup] run failed', error));
    sendSuccess(res, { steps: await pendingSetup(ALL_MIGRATIONS) }, 'Setup done');
  } catch (error) {
    next(error);
  }
});

export default router;
