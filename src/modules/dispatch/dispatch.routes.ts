import { NextFunction, Response, Router } from 'express';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { ForbiddenError, UnauthorizedError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { isFieldRole } from '../../lib/ownFieldScope';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import { DataScope } from '../users/users.types';
import { getRecommendations } from './dispatch.service';
import { attemptsQuerySchema, dispatchSettingsSchema, jobParams, queueQuerySchema, recommendationsQuerySchema, requestParams } from './dispatch.validation';
import { dispatchSettingsView, saveDispatchSettings } from './dispatchSettings';
import { listAttempts, listQueue, pauseJob, QueueActionResult, reapplyRules, resumeJob, runJobNow } from './dispatchQueue.service';

// Contract: documents/coordination/12-final-delivery-contracts.md, section 6.

const router = Router();
const mayAssign = [authMiddleware, requirePermission('serviceRequests', 'assign')];
const maySet = [authMiddleware, requirePermission('config', 'manageSettings')];

type Work = (user: AccessTokenPayload, scope: DataScope, req: ScopedRequest) => Promise<{ data: unknown; message: string }>;

/** Partner owners hold serviceRequests.assign for their own technicians only; everything here is the office's. */
const office = (work: Work) => async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    if (isFieldRole(req.user.role) && !req.user.officeAssigner) throw new ForbiddenError('Only the office can assign jobs');
    const { data, message } = await work(req.user, req.scope, req);
    sendSuccess(res, data, message);
  } catch (error) { next(error); }
};

router.get('/service-requests/:id/recommendations', ...mayAssign, validate(requestParams, 'params'), validate(recommendationsQuerySchema, 'query'), office(async (user, scope, req) => {
  const { includeIneligible, branchId } = req.query as { includeIneligible?: string; branchId?: string };
  return { data: await getRecommendations(paramAsString(req.params.id), { includeIneligible: includeIneligible === 'true', branchId }, scope, user), message: 'People for this job' };
}));

router.get('/dispatch/settings', ...maySet, office(async () => ({ data: await dispatchSettingsView(), message: 'Automatic assignment settings' })));
router.put('/dispatch/settings', ...maySet, validate(dispatchSettingsSchema), office(async (user, _scope, req) => {
  const data = await saveDispatchSettings(req.body, user);
  // Jobs that are waiting now follow the new rules too.
  await reapplyRules();
  return { data, message: 'Automatic assignment settings saved' };
}));

router.get('/dispatch/queue', ...mayAssign, validate(queueQuerySchema, 'query'), office(async (user, scope, req) => ({ data: await listQueue(req.query as { serviceRequestId?: string }, scope, user), message: 'Jobs waiting for assignment' })));
router.get('/dispatch/attempts', ...mayAssign, validate(attemptsQuerySchema, 'query'), office(async (user, scope, req) => ({ data: await listAttempts(String(req.query.serviceRequestId), scope, user), message: 'Automatic assignment tries' })));

const action = (run: (id: string, scope: DataScope, user: AccessTokenPayload) => Promise<QueueActionResult>) => office(async (user, scope, req) => {
  const data = await run(paramAsString(req.params.serviceRequestId), scope, user);
  return { data, message: data.message };
});
router.post('/dispatch/jobs/:serviceRequestId/run', ...mayAssign, validate(jobParams, 'params'), action(runJobNow));
router.post('/dispatch/jobs/:serviceRequestId/pause', ...mayAssign, validate(jobParams, 'params'), action(pauseJob));
router.post('/dispatch/jobs/:serviceRequestId/resume', ...mayAssign, validate(jobParams, 'params'), action(resumeJob));

export default router;
