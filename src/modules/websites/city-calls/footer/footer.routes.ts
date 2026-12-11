import { NextFunction, Request, Response, Router } from 'express';
import { resolveActor } from '../../../../lib/actor';
import { sendSuccess } from '../../../../lib/apiResponse';
import { authMiddleware } from '../../../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../../../middleware/permission.middleware';
import { validate } from '../../../../middleware/validate.middleware';
import * as footerService from './footer.service';
import { footerSchema } from './footer.validation';

// Admin → Website Section → Footer.
const router = Router();
const basePath = '/websites/city-calls/footer';

// Website: GET /public/websites/city-calls/footer
router.get('/public/websites/city-calls/footer', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await footerService.getPublicFooter(), 'Footer fetched successfully');
  } catch (error) {
    next(error);
  }
});

router.get(basePath, authMiddleware, requirePermission('marketing', 'view'), async (_req: ScopedRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await footerService.getFooter(), 'Footer fetched successfully');
  } catch (error) {
    next(error);
  }
});

router.put(
  basePath,
  authMiddleware,
  requirePermission('marketing', 'edit'),
  validate(footerSchema),
  async (req: ScopedRequest, res: Response, next: NextFunction) => {
    try {
      const actor = await resolveActor(req.user?.sub);
      sendSuccess(res, await footerService.updateFooter(req.body, actor), 'Footer saved successfully');
    } catch (error) {
      next(error);
    }
  }
);

export default router;
