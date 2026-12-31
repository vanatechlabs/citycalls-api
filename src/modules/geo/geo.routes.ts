import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { publicApiRateLimit } from '../../middleware/rateLimit.middleware';
import * as ctrl from './geo.controller';

const router = Router();
router.get('/geo/pincode/:pincode', authMiddleware, ctrl.checkAreaHandler);
router.get('/public/geo/pincode/:pincode', publicApiRateLimit, ctrl.pincodeInfoHandler);

export default router;
