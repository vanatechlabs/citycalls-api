import { NextFunction, Request, Response, Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { publicApiRateLimit } from '../../middleware/rateLimit.middleware';
import { validate } from '../../middleware/validate.middleware';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { ForbiddenError, UnauthorizedError } from '../../lib/errors';
import * as skills from './skills.service';
import { createSkillSchema, listSkillsQuerySchema, updateSkillSchema } from './skills.validation';

const router = Router();

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};

function actorOf(req: ScopedRequest) {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}
function superAdmin(req: ScopedRequest) {
  const user = actorOf(req);
  if (user.role !== 'SUPER_ADMIN') throw new ForbiddenError('Only a Super Admin can archive, restore or delete a skill');
  return user;
}
// Which technician has which skill, with their mobile, is for the office:
// config.view is also held by customers and field staff (for the plain lists).
const NOT_OFFICE = ['CUSTOMER', 'BUSINESS_CUSTOMER', 'EMPLOYEE', 'TECHNICIAN', 'VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN', 'OUTSOURCED_PARTNER'];
// An employee working in the admin panel has this menu ticked for them.
const isOffice = (req: ScopedRequest) => !NOT_OFFICE.includes(actorOf(req).role) || !!req.menuAccess?.length;

router.get('/public/onboarding/options', publicApiRateLimit, handle(async (_req, res) => {
  sendSuccess(res, await skills.getOnboardingOptions(), 'Categories and skills');
}));

router.get('/skills', authMiddleware, requirePermission('config', 'view'), validate(listSkillsQuerySchema, 'query'), handle(async (req, res) => {
  sendSuccess(res, await skills.listSkills(req.query as never, isOffice(req)), 'Skills');
}));

router.post('/skills', authMiddleware, requirePermission('config', 'edit'), validate(createSkillSchema), handle(async (req, res) => {
  sendSuccess(res, await skills.createSkill(req.body, actorOf(req)), 'Skill added', null, 201);
}));

router.patch('/skills/:id', authMiddleware, requirePermission('config', 'edit'), validate(updateSkillSchema), handle(async (req, res) => {
  sendSuccess(res, await skills.updateSkill(paramAsString(req.params.id), req.body, actorOf(req)), 'Skill saved');
}));

router.get('/skills/:id/partners', authMiddleware, requirePermission('config', 'view'), handle(async (req, res) => {
  if (!isOffice(req)) throw new ForbiddenError('This is an office screen');
  sendSuccess(res, await skills.listSkillPartners(paramAsString(req.params.id)), 'Partners with this skill');
}));

router.post('/skills/:id/archive', authMiddleware, handle(async (req, res) => {
  sendSuccess(res, await skills.setSkillArchived(paramAsString(req.params.id), true, superAdmin(req)), 'Skill archived');
}));

router.post('/skills/:id/restore', authMiddleware, handle(async (req, res) => {
  sendSuccess(res, await skills.setSkillArchived(paramAsString(req.params.id), false, superAdmin(req)), 'Skill restored');
}));

router.delete('/skills/:id', authMiddleware, handle(async (req, res) => {
  await skills.deleteSkill(paramAsString(req.params.id), superAdmin(req));
  sendSuccess(res, null, 'Skill deleted');
}));

export default router;
