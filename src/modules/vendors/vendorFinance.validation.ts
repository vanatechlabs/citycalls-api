import { z } from 'zod';
import { Types } from 'mongoose';

const recordId = z.string().refine((value) => Types.ObjectId.isValid(value), 'Invalid id');

export const createVendorInvoiceSchema = z.object({
  vendorId: z.string(),
  serviceRequestIds: z.array(z.string()).min(1),
  grossAmount: z.number().positive(),
  periodStart: z.coerce.date().optional(),
  periodEnd: z.coerce.date().optional(),
});

export const createVendorPayoutSchema = z.object({
  vendorId: z.string(),
  vendorInvoiceIds: z.array(z.string()).min(1),
});

// Only `reference` was asked for before; the rest is optional so the vendor
// page keeps working. The Payouts page always sends the date.
export const markPayoutPaidSchema = z.object({
  reference: z.string().trim().min(1, 'Enter the bank reference').max(100),
  paidAt: z.coerce.date().optional(),
  evidenceFileId: recordId.optional(),
  note: z.string().trim().max(1000).optional(),
  expectedAmount: z.number().optional(),
});

export const bulkApproveInvoicesSchema = z.object({
  ids: z.array(recordId).min(1, 'Pick at least one invoice').max(100),
  // The total shown to the person who approved.
  expectedTotal: z.number().optional(),
});

export const listVendorFinanceQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  vendorId: z.string().optional(),
  status: z.string().optional(),
});
