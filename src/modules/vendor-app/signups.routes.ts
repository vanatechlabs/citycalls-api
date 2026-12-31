import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { env } from '../../config/env';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { publicApiRateLimit, publicBookingRateLimit } from '../../middleware/rateLimit.middleware';
import { validate } from '../../middleware/validate.middleware';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { ForbiddenError, UnauthorizedError, ValidationError } from '../../lib/errors';
import { menuGrantScope } from '../../lib/menuGrants';
import { getDataScope } from '../../lib/permissionCache';
import { clearOldApplicantFiles, saveApplicantFile } from '../files/privateFiles';
import { VENDOR_ROLES } from '../users/mobile';
import * as service from './signups.service';
import { addPapersSchema, approveSignupSchema, listSignupsQuerySchema, rejectSignupSchema, requestDocumentsSchema, signupDocumentsSchema, signupStatusQuerySchema, vendorSignupSchema } from './signups.validation';

const router = Router();

type Handler = (req: ScopedRequest & { file?: Express.Multer.File }, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};

/** Applications are reviewed by the head office only. */
function reviewer(req: ScopedRequest) {
  if (!req.user || !req.scope) throw new UnauthorizedError();
  if (VENDOR_ROLES.includes(req.user.role)) throw new ForbiddenError('This is an office screen');
  if (req.scope !== 'ALL') throw new ForbiddenError('Only head-office admins can do this');
  return req.user;
}

// ── The applicant (not signed in) ───────────────────────────────────────────

const uploadRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.nodeEnv === 'production' ? 40 : 400,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many uploads from this network. Please try again in a few minutes.', data: null, meta: null, errors: [{ field: 'rateLimit', code: 'RATE_LIMITED', message: 'Too many uploads. Please try again in a few minutes.' }] },
});

const MAX_MB = 10;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_MB * 1024 * 1024, files: 1, fields: 5 } }).single('file');
/** Multer's own errors ("File too large") would answer 500. */
const oneFile = (req: Request, res: Response, next: NextFunction) => {
  upload(req, res, (error: unknown) => {
    if (!(error instanceof multer.MulterError)) return next(error);
    const tooBig = error.code === 'LIMIT_FILE_SIZE';
    next(new ValidationError([{ field: 'file', code: tooBig ? 'FILE_TOO_LARGE' : 'FILE_INVALID', message: tooBig ? `This file is larger than ${MAX_MB} MB. Please send a smaller one.` : 'Send one file at a time.' }]));
  });
};

router.post('/public/vendor-signups/documents', uploadRateLimit, oneFile, handle(async (req, res) => {
  if (!req.file) throw new ValidationError([{ field: 'file', code: 'REQUIRED_FIELD_MISSING', message: 'No file was uploaded' }]);
  const saved = await saveApplicantFile({ originalName: req.file.originalname, buffer: req.file.buffer });
  void clearOldApplicantFiles().catch((error) => console.error('[sign-ups] old uploads could not be cleared', error));
  sendSuccess(res, saved, 'Document received', null, 201);
}));

router.post('/public/vendor-signups', publicBookingRateLimit, validate(vendorSignupSchema), handle(async (req, res) => {
  sendSuccess(res, await service.createVendorSignup(req.body), 'Thanks! Our partner team will call you within 2 working days.', null, 201);
}));

router.get('/public/vendor-signups/:applicationNo', publicApiRateLimit, validate(signupStatusQuerySchema, 'query'), handle(async (req, res) => {
  sendSuccess(res, await service.getSignupStatus(paramAsString(req.params.applicationNo), String(req.query.mobile)), 'Application status');
}));

router.post('/public/vendor-signups/:applicationNo/documents', publicBookingRateLimit, validate(signupDocumentsSchema), handle(async (req, res) => {
  sendSuccess(res, await service.addSignupDocuments(paramAsString(req.params.applicationNo), req.body.mobile, req.body), 'Thanks! We got your documents and will look at them soon.');
}));

// ── The office ──────────────────────────────────────────────────────────────

router.get('/vendor-app/signups', authMiddleware, requirePermission('vendors', 'create'), validate(listSignupsQuerySchema, 'query'), handle(async (req, res) => {
  reviewer(req);
  const { items, meta } = await service.listVendorSignups(req.query as never);
  sendSuccess(res, items, 'Partner requests', meta);
}));

router.get('/vendor-app/signups/:id', authMiddleware, requirePermission('vendors', 'create'), handle(async (req, res) => {
  reviewer(req);
  sendSuccess(res, await service.getVendorSignup(paramAsString(req.params.id)), 'Partner request');
}));

router.post('/vendor-app/signups/:id/documents', authMiddleware, requirePermission('vendors', 'create'), validate(addPapersSchema), handle(async (req, res) => {
  const user = reviewer(req);
  sendSuccess(res, await service.addPapersByOffice(paramAsString(req.params.id), req.body, user), 'Document added');
}));

router.patch('/vendor-app/signups/:id/approve', authMiddleware, requirePermission('vendors', 'create'), validate(approveSignupSchema), handle(async (req, res) => {
  const user = reviewer(req);
  const mayAddEmployees = (getDataScope(user.role, 'employees', 'create') ?? menuGrantScope(req.menuAccess, 'employees', 'create')) === 'ALL';
  const result = await service.approveVendorSignup(paramAsString(req.params.id), req.body, user, mayAddEmployees);
  await logActivity({
    entityType: result.employeeId ? 'EMPLOYEE' : 'VENDOR', entityId: (result.employeeId ?? result.vendorId)!, user, action: 'VENDOR_SIGNUP_APPROVED', module: 'vendors',
    newValue: { signupId: paramAsString(req.params.id) },
  });
  sendSuccess(res, result, `Approved. ${result.employeeId ? 'The employee' : 'The vendor'} can now sign in with OTP on their number.`);
}));

router.patch('/vendor-app/signups/:id/reject', authMiddleware, requirePermission('vendors', 'create'), validate(rejectSignupSchema), handle(async (req, res) => {
  const user = reviewer(req);
  sendSuccess(res, await service.rejectVendorSignup(paramAsString(req.params.id), req.body.note, user), 'Request rejected');
}));

router.patch('/vendor-app/signups/:id/request-documents', authMiddleware, requirePermission('vendors', 'create'), validate(requestDocumentsSchema), handle(async (req, res) => {
  const user = reviewer(req);
  sendSuccess(res, await service.requestSignupDocuments(paramAsString(req.params.id), req.body, user), 'The applicant has been asked for these documents');
}));

export default router;
