import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission } from '../../middleware/permission.middleware';
import { requirePayoutAction } from '../payouts/payoutAccess';
import { validate } from '../../middleware/validate.middleware';
import {
  createVendorInvoiceSchema,
  createVendorPayoutSchema,
  markPayoutPaidSchema,
  listVendorFinanceQuerySchema,
  bulkApproveInvoicesSchema,
} from './vendorFinance.validation';
import * as ctrl from './vendorFinance.controller';

const router = Router();

// Seeing is vendors.viewFinancial (vendor owners have it for their own
// records). Approving and recording a payment are separate office rights.

router.get('/vendor-invoices', authMiddleware, requirePermission('vendors', 'viewFinancial'), validate(listVendorFinanceQuerySchema, 'query'), ctrl.listVendorInvoicesHandler);
router.post('/vendor-invoices', authMiddleware, requirePayoutAction('approvePayout'), validate(createVendorInvoiceSchema), ctrl.createVendorInvoiceHandler);
router.post('/vendor-invoices/sync', authMiddleware, requirePermission('vendors', 'viewFinancial'), ctrl.syncVendorSettlementsHandler);
router.post('/vendor-invoices/bulk-approve', authMiddleware, requirePayoutAction('approvePayout'), validate(bulkApproveInvoicesSchema), ctrl.bulkApproveVendorInvoicesHandler);
router.patch('/vendor-invoices/:id/approve', authMiddleware, requirePayoutAction('approvePayout'), ctrl.approveVendorInvoiceHandler);

router.get('/vendor-payouts', authMiddleware, requirePermission('vendors', 'viewFinancial'), validate(listVendorFinanceQuerySchema, 'query'), ctrl.listVendorPayoutsHandler);
router.post('/vendor-payouts', authMiddleware, requirePayoutAction('approvePayout'), validate(createVendorPayoutSchema), ctrl.createVendorPayoutHandler);
router.patch('/vendor-payouts/:id/mark-paid', authMiddleware, requirePayoutAction('markPayoutPaid'), validate(markPayoutPaidSchema), ctrl.markPayoutPaidHandler);

export default router;
