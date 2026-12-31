import { RequestHandler, Router } from 'express';
import multer from 'multer';
import { ValidationError } from '../../lib/errors';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import { requireOfficeView, requirePayoutAction } from './payoutAccess';
import { PROOF_MAX_BYTES } from './paymentProof';
import * as ctrl from './payouts.controller';
import { addAdjustmentSchema, exportPayoutsQuerySchema, listPayoutsQuerySchema, payoutParamsSchema, payoutSummaryQuerySchema, reasonSchema, releaseSchema, statementQuerySchema, vendorAdjustmentSchema } from './payouts.validation';

// The office's payout workspace. Approving an invoice, making a payout and
// recording a payment stay on /vendor-invoices and /vendor-payouts; these
// routes add what those don't have. :id is a vendor invoice or a payout.

const router = Router();
const office = [authMiddleware, requireOfficeView];
const approver = [authMiddleware, requirePayoutAction('approvePayout')];
const payer = [authMiddleware, requirePayoutAction('markPayoutPaid')];
const id = validate(payoutParamsSchema, 'params');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PROOF_MAX_BYTES, files: 1 } }).single('file');
// A file over the limit is the sender's mistake, not a server error.
const proof: RequestHandler = (req, res, next) => upload(req, res, (err: unknown) => next(err instanceof multer.MulterError
  ? new ValidationError([{ field: 'file', code: err.code === 'LIMIT_FILE_SIZE' ? 'FILE_TOO_LARGE' : 'FILE_NOT_ACCEPTED', message: err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 10 MB.' : 'Send one file.' }])
  : err));

router.get('/payouts', office, validate(listPayoutsQuerySchema, 'query'), ctrl.listPayoutsHandler);
router.get('/payouts/summary', office, validate(payoutSummaryQuerySchema, 'query'), ctrl.payoutSummaryHandler);
router.get('/payouts/reconciliation', office, ctrl.reconciliationHandler);
router.get('/payouts/export', office, validate(exportPayoutsQuerySchema, 'query'), ctrl.exportPayoutsHandler);
// The only one a vendor's own login may open, and only for itself.
router.get('/payouts/statement', authMiddleware, requirePermission('vendors', 'viewFinancial'), validate(statementQuerySchema, 'query'), ctrl.statementHandler);
router.post('/payouts/adjustments', approver, validate(vendorAdjustmentSchema), ctrl.vendorAdjustmentHandler);
router.get('/payouts/:id', office, id, ctrl.payoutDetailHandler);
router.get('/payouts/:id/proof', office, id, ctrl.readProofHandler);

router.post('/payouts/:id/adjustments', approver, id, validate(addAdjustmentSchema), ctrl.addAdjustmentHandler);
router.post('/payouts/:id/hold', approver, id, validate(reasonSchema), ctrl.holdHandler);
router.post('/payouts/:id/release', approver, id, validate(releaseSchema), ctrl.releaseHandler);
router.post('/payouts/:id/reject', approver, id, validate(reasonSchema), ctrl.rejectHandler);

router.post('/payouts/:id/proof', payer, id, proof, ctrl.saveProofHandler);
router.post('/payouts/:id/processing', payer, id, ctrl.processingHandler);
router.post('/payouts/:id/fail', payer, id, validate(reasonSchema), ctrl.failHandler);
router.post('/payouts/:id/retry', payer, id, ctrl.retryHandler);

export default router;
