import { Router, Request, Response, NextFunction } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import { publicApiRateLimit } from '../../middleware/rateLimit.middleware';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { UnauthorizedError, ForbiddenError } from '../../lib/errors';
import { logActivity } from '../../lib/auditLog';
import { menuGrantScope } from '../../lib/menuGrants';
import { getDataScope } from '../../lib/permissionCache';
import signupRoutes from './signups.routes';
import * as service from './vendorApp.service';
import { hostsOf } from '../app-content/ownImages';
import {
  geoSchema,
  setKycSchema,
  kycQueueQuerySchema,
  liveQuerySchema,
  suggestionsQuerySchema,
  updateConfigSchema,
} from './vendorApp.validation';

const router = Router();

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};

const VENDOR_ROLES = ['VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN'];
function userOf(req: ScopedRequest) {
  if (!req.user || !req.scope) throw new UnauthorizedError();
  return req.user;
}
// Partner companies hold 'vendors' permissions for their own record; the
// office-side screens below (signups, KYC, coverage, settings) are not theirs.
function officeOnly(req: ScopedRequest) {
  const user = userOf(req);
  if (VENDOR_ROLES.includes(user.role)) throw new ForbiddenError('This is an office screen');
  return user;
}
function adminOnly(req: ScopedRequest) {
  const user = officeOnly(req);
  if (req.scope !== 'ALL') throw new ForbiddenError('Only head-office admins can do this');
  return user;
}

// ── Partner app ──────────────────────────────────────────────────────────────

router.get('/public/vendor-app/info', publicApiRateLimit, handle(async (_req, res) => {
  sendSuccess(res, await service.getPublicVendorAppInfo(), 'Partner app info');
}));

router.get('/public/vendor-app/theme', publicApiRateLimit, handle(async (_req, res) => {
  sendSuccess(res, await service.getPublicVendorAppTheme(), 'Partner app theme');
}));

router.get('/vendor-app/config', authMiddleware, handle(async (req, res) => {
  if (!req.user) throw new UnauthorizedError();
  sendSuccess(res, await service.getVendorAppConfigForApp(), 'Partner app settings');
}));

router.post('/me/location', authMiddleware, validate(geoSchema), handle(async (req, res) => {
  if (!req.user) throw new UnauthorizedError();
  sendSuccess(res, await service.recordOwnLocation(req.user, req.body), 'Location saved');
}));

// ── Dispatch helpers ─────────────────────────────────────────────────────────

router.get(
  '/service-requests/:id/dispatch-suggestions',
  authMiddleware,
  requirePermission('serviceRequests', 'assign'),
  validate(suggestionsQuerySchema, 'query'),
  handle(async (req, res) => {
    const user = officeOnly(req);
    const result = await service.getDispatchSuggestions(paramAsString(req.params.id), req.query as never, req.scope!, user);
    sendSuccess(res, result, 'Dispatch suggestions');
  }),
);

router.get('/vendor-app/live', authMiddleware, requirePermission('serviceRequests', 'assign'), validate(liveQuerySchema, 'query'), handle(async (req, res) => {
  const user = officeOnly(req);
  sendSuccess(res, await service.listLiveTechnicians(req.query as never, req.scope!, user), 'Live technicians');
}));

// ── Applications to join ─────────────────────────────────────────────────────

router.use(signupRoutes);

// ── KYC ──────────────────────────────────────────────────────────────────────

router.get('/vendor-app/kyc', authMiddleware, requirePermission('vendors', 'edit'), validate(kycQueueQuerySchema, 'query'), handle(async (req, res) => {
  adminOnly(req);
  sendSuccess(res, await service.listKycQueue(req.query as never), 'KYC queue');
}));

router.get('/vendors/:id/kyc', authMiddleware, requirePermission('vendors', 'edit'), handle(async (req, res) => {
  adminOnly(req);
  sendSuccess(res, await service.getVendorKyc(paramAsString(req.params.id)), 'Vendor KYC');
}));

router.get('/vendors/:id/kyc/pan', authMiddleware, requirePermission('vendors', 'edit'), handle(async (req, res) => {
  const user = adminOnly(req);
  const id = paramAsString(req.params.id);
  const result = await service.getVendorPan(id);
  await logActivity({ entityType: 'VENDOR', entityId: id, user, action: 'VENDOR_PAN_VIEWED', module: 'vendors' });
  res.set('Cache-Control', 'private, no-store');
  sendSuccess(res, result, 'PAN');
}));

router.patch('/vendors/:id/kyc', authMiddleware, requirePermission('vendors', 'edit'), validate(setKycSchema), handle(async (req, res) => {
  const user = adminOnly(req);
  const id = paramAsString(req.params.id);
  // Payments go to a verified account, so this takes the same right as approving a bank change.
  if (req.body.item === 'bank' && !(getDataScope(user.role, 'vendors', 'approveBank') ?? menuGrantScope(req.menuAccess, 'vendors', 'approveBank'))) {
    throw new ForbiddenError('Only finance can check bank details');
  }
  const vendor = await service.setVendorKyc(id, req.body, user);
  await logActivity({ entityType: 'VENDOR', entityId: id, user, action: 'VENDOR_KYC_REVIEWED', module: 'vendors', newValue: req.body });
  sendSuccess(res, vendor, req.body.status === 'VERIFIED' ? 'Marked verified' : req.body.status === 'REJECTED' ? 'Marked rejected' : 'Moved back to pending');
}));

// ── Coverage & settings ──────────────────────────────────────────────────────

router.get('/vendor-app/coverage', authMiddleware, requirePermission('vendors', 'view'), handle(async (req, res) => {
  officeOnly(req);
  sendSuccess(res, await service.getCoverage(), 'Coverage');
}));

router.get('/vendor-app/settings', authMiddleware, requirePermission('vendors', 'edit'), handle(async (req, res) => {
  adminOnly(req);
  sendSuccess(res, await service.getVendorAppConfigForAdmin(), 'Partner app settings');
}));

router.put('/vendor-app/settings', authMiddleware, requirePermission('vendors', 'edit'), validate(updateConfigSchema), handle(async (req, res) => {
  const user = adminOnly(req);
  const config = await service.updateVendorAppConfig(req.body, user, hostsOf(req));
  await logActivity({ entityType: 'VENDOR_APP_CONFIG', entityId: String(config?._id ?? ''), user, action: 'VENDOR_APP_SETTINGS_UPDATED', module: 'vendors', newValue: req.body });
  sendSuccess(res, config, 'Partner app settings saved');
}));

export default router;
