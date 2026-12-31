import { z } from 'zod';
import { HAPPY_CALL_OUTCOMES, HAPPY_CALL_STATUSES } from './happyCalls.model';
import { REOPEN_REQUEST_STATUSES } from './reopenRecords.model';
import { repeatVisitShape } from '../service-requests/serviceRequests.validation';

export const recordHappyCallOutcomeSchema = z.object({
  // Older screens send status, newer ones outcomeStatus.
  status: z.enum(HAPPY_CALL_STATUSES).optional(),
  outcomeStatus: z.enum(HAPPY_CALL_OUTCOMES).optional(),
  outcome: z.string().optional(),
  customerSatisfaction: z.number().min(1).max(5).optional(),
  remarks: z.string().optional(),
  reopenRequested: z.boolean().default(false),
  escalationRequired: z.boolean().default(false),
  nextFollowUpDate: z.coerce.date().optional(),
  recordingUrl: z.string().optional(),
}).refine((data) => data.status || data.outcomeStatus, { message: 'Choose how the call went', path: ['outcomeStatus'] });

export const reassignHappyCallSchema = z.object({
  assignedTo: z.string(),
});

export const listHappyCallsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(HAPPY_CALL_STATUSES).optional(),
  outcomeStatus: z.enum(HAPPY_CALL_OUTCOMES).optional(),
  assignedTo: z.string().optional(),
});

export const listReopenRequestsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(REOPEN_REQUEST_STATUSES).optional(),
});

// The old screen sends nothing at all: then the same technician goes, free of charge.
export const approveReopenRequestSchema = z.preprocess((body) => body ?? {}, z.object(repeatVisitShape));

export const rejectReopenRequestSchema = z.object({
  reason: z.string().min(1),
});
