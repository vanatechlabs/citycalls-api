import { Router, Request, Response, NextFunction } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { otpRateLimit } from '../../middleware/rateLimit.middleware';
import { validate } from '../../middleware/validate.middleware';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { ForbiddenError, UnauthorizedError } from '../../lib/errors';
import { VENDOR_ROLES } from '../users/mobile';
import * as bank from './bankChange.service';
import { getOwnPapers, saveOwnPapers } from './ownPapers.service';
import { ownPapersInput } from './partner.validation';
import { approveBankChangeSchema, listBankChangesSchema, ownBankDetailsSchema, rejectBankChangeSchema } from './bankChange.validation';

// Bank details of vendor companies, and a partner's own papers. The answers of GET /public/onboarding/options
// come from the skills module, sign-ups from the vendor-app module.

const router = Router();

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};

/** Only the owner: not the manager, not a technician, not the office. */
function owner(req: ScopedRequest) {
  if (!req.user) throw new UnauthorizedError();
  if (req.user.role !== 'VENDOR_OWNER' || !req.user.vendorId) throw new ForbiddenError('Only the owner of the company can see and change the bank details');
  return req.user;
}
function finance(req: ScopedRequest) {
  if (!req.user) throw new UnauthorizedError();
  if (VENDOR_ROLES.includes(req.user.role)) throw new ForbiddenError('This is an office screen');
  return req.user;
}

router.get('/vendor-app/bank-details', authMiddleware, requirePermission('vendors', 'view'), handle(async (req, res) => {
  sendSuccess(res, await bank.getOwnBankDetails(owner(req)), 'Bank details');
}));
router.post('/vendor-app/bank-details/otp', otpRateLimit, authMiddleware, requirePermission('vendors', 'edit'), handle(async (req, res) => {
  sendSuccess(res, await bank.sendBankOtp(owner(req)), 'We sent a code to your mobile number');
}));
router.post('/vendor-app/bank-details', authMiddleware, requirePermission('vendors', 'edit'), validate(ownBankDetailsSchema), handle(async (req, res) => {
  sendSuccess(res, await bank.requestOwnBankChange(owner(req), req.body), 'Sent for approval. Until then your payments go to the old account.', null, 201);
}));

// Own papers in the Vendor app. Always the signed-in person's, so no other right is needed.
const signedIn = (req: ScopedRequest) => {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
};
router.get('/vendor-app/my-papers', authMiddleware, handle(async (req, res) => {
  sendSuccess(res, await getOwnPapers(signedIn(req)), 'Your papers');
}));
router.patch('/vendor-app/my-papers', authMiddleware, validate(ownPapersInput), handle(async (req, res) => {
  sendSuccess(res, await saveOwnPapers(signedIn(req), req.body), 'Saved. Our team will check your papers.');
}));

router.get('/vendor-bank-changes', authMiddleware, requirePermission('vendors', 'approveBank'), validate(listBankChangesSchema, 'query'), handle(async (req, res) => {
  finance(req);
  const { items, meta } = await bank.listBankChanges(req.query as never);
  sendSuccess(res, items, 'Bank changes', meta);
}));
router.post('/vendor-bank-changes/:id/approve', authMiddleware, requirePermission('vendors', 'approveBank'), validate(approveBankChangeSchema), handle(async (req, res) => {
  sendSuccess(res, await bank.approveBankChange(paramAsString(req.params.id), req.body.note, finance(req)), 'Approved. Payments now go to the new account.');
}));
router.post('/vendor-bank-changes/:id/reject', authMiddleware, requirePermission('vendors', 'approveBank'), validate(rejectBankChangeSchema), handle(async (req, res) => {
  sendSuccess(res, await bank.rejectBankChange(paramAsString(req.params.id), req.body.note, finance(req)), 'Rejected. The old account stays in use.');
}));
router.get('/vendor-bank-changes/:id/reveal', authMiddleware, requirePermission('vendors', 'approveBank'), handle(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  sendSuccess(res, await bank.revealBankAccount(paramAsString(req.params.id), finance(req)), 'Bank account');
}));

export default router;
