import { Response, NextFunction } from 'express';
import * as estimatesService from './estimates.service';
import * as proformaService from './proformaInvoices.service';
import * as invoicesService from './invoices.service';
import * as paymentsService from './payments.service';
import * as notesService from './creditDebitNotes.service';
import * as cashService from './cashCollections.service';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { UnauthorizedError, ForbiddenError } from '../../lib/errors';
import { assertOwnFieldRecord, isFieldRole } from '../../lib/ownFieldScope';

// OWN-scoped field users (technicians, vendor staff) may only see or act on
// finance records belonging to jobs assigned to them — see lib/ownFieldScope.ts.
const ownJob = (req: ScopedRequest, serviceRequestId: unknown) =>
  assertOwnFieldRecord(serviceRequestId, req.scope, req.user);

// A field user creating an estimate/invoice must tie it to one of their jobs.
async function assertCreateForOwnJob(req: ScopedRequest): Promise<void> {
  const serviceRequestId = (req.body as { serviceRequestId?: string }).serviceRequestId;
  if (req.scope === 'OWN' && req.user && isFieldRole(req.user.role) && !serviceRequestId) {
    throw new ForbiddenError('Link this document to one of your jobs');
  }
  if (serviceRequestId) await ownJob(req, serviceRequestId);
}

// --- Estimates ---
export async function createEstimateHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    await assertCreateForOwnJob(req);
    const estimate = await estimatesService.createEstimate(req.body, req.user);
    sendSuccess(res, estimate, 'Estimate created successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function listEstimatesHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const { items, meta } = await estimatesService.listEstimates(req.query as never, req.scope, req.user);
    sendSuccess(res, items, 'Estimates fetched successfully', meta);
  } catch (err) {
    next(err);
  }
}

export async function getEstimateHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const estimate = await estimatesService.getEstimate(paramAsString(req.params.id), req.user);
    await ownJob(req, estimate.serviceRequestId);
    sendSuccess(res, estimate, 'Estimate fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function shareEstimateHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { channels } = req.body as { channels: string[] };
    await ownJob(req, (await estimatesService.getEstimate(paramAsString(req.params.id), req.user)).serviceRequestId);
    const estimate = await estimatesService.shareEstimate(paramAsString(req.params.id), channels, req.user);
    sendSuccess(res, estimate, 'Estimate shared successfully');
  } catch (err) {
    next(err);
  }
}

export async function approveEstimateHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const estimate = await estimatesService.respondToEstimate(paramAsString(req.params.id), true, req.user);
    sendSuccess(res, estimate, 'Estimate approved successfully');
  } catch (err) {
    next(err);
  }
}

export async function approveEstimateOnSiteHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const estimate = await estimatesService.approveEstimateOnSite(paramAsString(req.params.id), req.body.signatureUrl, req.user);
    sendSuccess(res, estimate, 'Estimate approved with the customer\'s signature');
  } catch (err) {
    next(err);
  }
}

export async function rejectEstimateHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const estimate = await estimatesService.respondToEstimate(paramAsString(req.params.id), false, req.user);
    sendSuccess(res, estimate, 'Estimate rejected');
  } catch (err) {
    next(err);
  }
}

export async function convertEstimateHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    await ownJob(req, (await estimatesService.getEstimate(paramAsString(req.params.id), req.user)).serviceRequestId);
    const proforma = await proformaService.convertEstimateToProforma(paramAsString(req.params.id), req.user);
    sendSuccess(res, proforma, 'Estimate converted to proforma invoice successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

// --- Proforma Invoices ---
export async function listProformaInvoicesHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const { items, meta } = await proformaService.listProformaInvoices(req.query as never, req.scope, req.user);
    sendSuccess(res, items, 'Proforma invoices fetched successfully', meta);
  } catch (err) {
    next(err);
  }
}

export async function getProformaInvoiceHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const proforma = await proformaService.getProformaInvoice(paramAsString(req.params.id), req.user);
    await ownJob(req, proforma.serviceRequestId);
    sendSuccess(res, proforma, 'Proforma invoice fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function shareProformaInvoiceHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { channels } = req.body as { channels: string[] };
    await ownJob(req, (await proformaService.getProformaInvoice(paramAsString(req.params.id), req.user)).serviceRequestId);
    const proforma = await proformaService.shareProformaInvoice(paramAsString(req.params.id), channels, req.user);
    sendSuccess(res, proforma, 'Proforma invoice shared successfully');
  } catch (err) {
    next(err);
  }
}

export async function generateProformaFromServiceRequestHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    await ownJob(req, paramAsString(req.params.id));
    const proforma = await proformaService.generateProformaFromServiceRequest(paramAsString(req.params.id), req.user);
    sendSuccess(res, proforma, 'Proforma invoice generated and shared successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function acceptProformaInvoiceHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const proforma = await proformaService.acceptProformaInvoice(paramAsString(req.params.id), req.user);
    // Issue the final invoice now, so "Pay Online" (customer) and Cash/UPI
    // (technician) show up at once. If it fails the bill stays accepted and
    // the technician's Create Final Invoice still works.
    await invoicesService.convertProformaToInvoice(proforma.id, req.user, { onAccept: true })
      .catch((error) => console.error(`[finance] invoice after accepting bill ${proforma.id} failed`, error));
    sendSuccess(res, proforma, 'Proforma invoice accepted successfully');
  } catch (err) {
    next(err);
  }
}

export async function convertProformaHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    await ownJob(req, (await proformaService.getProformaInvoice(paramAsString(req.params.id), req.user)).serviceRequestId);
    const invoice = await invoicesService.convertProformaToInvoice(paramAsString(req.params.id), req.user);
    sendSuccess(res, invoice, 'Proforma invoice converted to invoice successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

// --- Invoices ---
export async function createDirectInvoiceHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    await assertCreateForOwnJob(req);
    const invoice = await invoicesService.createDirectInvoice(req.body, req.user);
    sendSuccess(res, invoice, 'Invoice created successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function listInvoicesHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const { items, meta } = await invoicesService.listInvoices(req.query as never, req.scope, req.user);
    sendSuccess(res, items, 'Invoices fetched successfully', meta);
  } catch (err) {
    next(err);
  }
}

export async function getInvoiceHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const invoice = await invoicesService.getInvoice(paramAsString(req.params.id), req.user);
    await ownJob(req, invoice.serviceRequestId);
    sendSuccess(res, invoice, 'Invoice fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function shareInvoiceHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { channels } = req.body as { channels: string[] };
    await ownJob(req, (await invoicesService.getInvoice(paramAsString(req.params.id), req.user)).serviceRequestId);
    const invoice = await invoicesService.shareInvoice(paramAsString(req.params.id), channels, req.user);
    sendSuccess(res, invoice, 'Invoice shared successfully');
  } catch (err) {
    next(err);
  }
}

export async function cancelInvoiceHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { reason } = req.body as { reason: string };
    await ownJob(req, (await invoicesService.getInvoice(paramAsString(req.params.id), req.user)).serviceRequestId);
    const invoice = await invoicesService.cancelInvoice(paramAsString(req.params.id), reason, req.user);
    sendSuccess(res, invoice, 'Invoice cancelled successfully');
  } catch (err) {
    next(err);
  }
}

// --- Payments ---
export async function recordPaymentHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    await ownJob(req, (await invoicesService.getInvoice(paramAsString(req.params.id), req.user)).serviceRequestId);
    const receipt = await paymentsService.recordPayment(paramAsString(req.params.id), req.body, req.user);
    sendSuccess(res, receipt, 'Payment recorded successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function listPaymentsHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    await ownJob(req, (await invoicesService.getInvoice(paramAsString(req.params.id), req.user)).serviceRequestId);
    const receipts = await paymentsService.listPaymentsForInvoice(paramAsString(req.params.id), req.user);
    sendSuccess(res, receipts, 'Payment receipts fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getPaymentReceiptHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const receipt = await paymentsService.getPaymentReceipt(paramAsString(req.params.id), req.user);
    sendSuccess(res, receipt, 'Payment receipt fetched successfully');
  } catch (err) {
    next(err);
  }
}

// --- Credit / Debit Notes ---
export async function issueCreditNoteHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const note = await notesService.issueCreditNote(req.body, req.user);
    sendSuccess(res, note, 'Credit note issued successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function issueDebitNoteHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const note = await notesService.issueDebitNote(req.body, req.user);
    sendSuccess(res, note, 'Debit note issued successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function listInvoiceNotesHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const notes = await notesService.listNotesForInvoice(paramAsString(req.params.id), req.user);
    sendSuccess(res, notes, 'Credit/debit notes fetched successfully');
  } catch (err) {
    next(err);
  }
}

// Cash our field employees collected, and the office's "Mark received".
export async function listCashCollectionsHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { state } = req.query as { state?: cashService.CashState };
    sendSuccess(res, await cashService.listCashCollections(state ?? 'WITH_STAFF', req.user));
  } catch (err) {
    next(err);
  }
}

export async function receiveCashHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { ids, note } = req.body as { ids: string[]; note?: string };
    const result = await cashService.receiveCash(ids, note, req.user);
    sendSuccess(res, result, `${result.received} cash entr${result.received === 1 ? 'y' : 'ies'} marked received`);
  } catch (err) {
    next(err);
  }
}
