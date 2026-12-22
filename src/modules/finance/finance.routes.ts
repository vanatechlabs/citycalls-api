import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import {
  createEstimateSchema,
  shareDocumentSchema,
  approveOnSiteSchema,
  createDirectInvoiceSchema,
  cancelInvoiceSchema,
  recordPaymentSchema,
  issueNoteSchema,
  listFinanceQuerySchema,
  cashCollectionsQuerySchema,
  receiveCashSchema,
} from './finance.validation';
import * as ctrl from './finance.controller';

const router = Router();

// Estimates
router.get('/estimates', authMiddleware, requirePermission('finance', 'view'), validate(listFinanceQuerySchema, 'query'), ctrl.listEstimatesHandler);
router.get('/estimates/:id', authMiddleware, requirePermission('finance', 'view'), ctrl.getEstimateHandler);
router.post('/estimates', authMiddleware, requirePermission('finance', 'create'), validate(createEstimateSchema), ctrl.createEstimateHandler);
router.post('/estimates/:id/share', authMiddleware, requirePermission('finance', 'edit'), validate(shareDocumentSchema), ctrl.shareEstimateHandler);
router.patch('/estimates/:id/approve', authMiddleware, requirePermission('finance', 'edit'), ctrl.approveEstimateHandler);
router.patch('/estimates/:id/reject', authMiddleware, requirePermission('finance', 'edit'), ctrl.rejectEstimateHandler);
// The customer signs on the technician's phone (no customer app needed).
router.post('/estimates/:id/approve-on-site', authMiddleware, requirePermission('finance', 'create'), validate(approveOnSiteSchema), ctrl.approveEstimateOnSiteHandler);
router.post('/estimates/:id/convert', authMiddleware, requirePermission('finance', 'edit'), ctrl.convertEstimateHandler);

// Proforma Invoices
router.get('/proforma-invoices', authMiddleware, requirePermission('finance', 'view'), validate(listFinanceQuerySchema, 'query'), ctrl.listProformaInvoicesHandler);
router.post(
  '/service-requests/:id/generate-proforma-invoice',
  authMiddleware,
  requirePermission('finance', 'create'),
  ctrl.generateProformaFromServiceRequestHandler
);
router.get('/proforma-invoices/:id', authMiddleware, requirePermission('finance', 'view'), ctrl.getProformaInvoiceHandler);
router.post('/proforma-invoices/:id/share', authMiddleware, requirePermission('finance', 'edit'), validate(shareDocumentSchema), ctrl.shareProformaInvoiceHandler);
router.patch('/proforma-invoices/:id/accept', authMiddleware, requirePermission('finance', 'edit'), ctrl.acceptProformaInvoiceHandler);
router.post('/proforma-invoices/:id/convert', authMiddleware, requirePermission('finance', 'edit'), ctrl.convertProformaHandler);

// Invoices
router.get('/invoices', authMiddleware, requirePermission('finance', 'view'), validate(listFinanceQuerySchema, 'query'), ctrl.listInvoicesHandler);
router.get('/invoices/:id', authMiddleware, requirePermission('finance', 'view'), ctrl.getInvoiceHandler);
router.post('/invoices', authMiddleware, requirePermission('finance', 'create'), validate(createDirectInvoiceSchema), ctrl.createDirectInvoiceHandler);
router.post('/invoices/:id/share', authMiddleware, requirePermission('finance', 'edit'), validate(shareDocumentSchema), ctrl.shareInvoiceHandler);
router.post('/invoices/:id/cancel', authMiddleware, requirePermission('finance', 'edit'), validate(cancelInvoiceSchema), ctrl.cancelInvoiceHandler);
router.post('/invoices/:id/payments', authMiddleware, requirePermission('finance', 'edit'), validate(recordPaymentSchema), ctrl.recordPaymentHandler);
router.get('/invoices/:id/payments', authMiddleware, requirePermission('finance', 'view'), ctrl.listPaymentsHandler);
router.get('/invoices/:id/notes', authMiddleware, requirePermission('finance', 'view'), ctrl.listInvoiceNotesHandler);

// Payment Receipts
router.get('/payment-receipts/:id', authMiddleware, requirePermission('finance', 'view'), ctrl.getPaymentReceiptHandler);

// Cash with field employees (office only; roles are checked in the service).
router.get('/cash-collections', authMiddleware, requirePermission('finance', 'view'), validate(cashCollectionsQuerySchema, 'query'), ctrl.listCashCollectionsHandler);
router.post('/cash-collections/receive', authMiddleware, requirePermission('finance', 'view'), validate(receiveCashSchema), ctrl.receiveCashHandler);

// Credit / Debit Notes
router.post('/credit-notes', authMiddleware, requirePermission('finance', 'edit'), validate(issueNoteSchema), ctrl.issueCreditNoteHandler);
router.post('/debit-notes', authMiddleware, requirePermission('finance', 'edit'), validate(issueNoteSchema), ctrl.issueDebitNoteHandler);

export default router;
