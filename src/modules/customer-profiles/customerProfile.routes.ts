import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { resolveActor } from '../../lib/actor';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { validate } from '../../middleware/validate.middleware';
import { CUSTOMER_ORIGINS } from './customerProfile.model';
import * as service from './customerProfile.service';
import { officeOnly, superAdminOnly, viewerOf } from './requestAccess';
import { latestRequestRows } from './requestList.service';

// Customer Section (All Customers + customer profile) and the admin top
// bar's customer search. Profiles are kept up to date by the Service Call /
// Call Enquiry / website enquiry saves themselves; here they are looked up,
// exported, moved to another status (their latest call) or removed.
const router = Router();
const BASE = '/customer-profiles';

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};

export const searchQuerySchema = z.object({
  q: z.string().trim().min(2, 'Type at least 2 characters to search').max(100),
});

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date');
const validRange = (v: { from?: string; to?: string }) => !v.from || !v.to || v.from <= v.to;
const rangeError = { message: 'From date must be on or before the To date', path: ['to'] };

// Search text and custom date range (India dates, both days included), on the
// customer's last activity or the day they first called / enquired.
const filterFields = {
  q: z.string().trim().max(100).optional(),
  from: day.optional(),
  to: day.optional(),
  dateField: z.enum(['lastSeenAt', 'firstSeenAt']).default('lastSeenAt'),
  website: z.enum(service.CUSTOMER_WEBSITES).optional(),
  source: z.enum(CUSTOMER_ORIGINS).optional(),
};

export const statusCountsQuerySchema = z.object(filterFields).refine(validRange, rangeError);

// Counts on the brand and channel filters of All Customer List (each with the other as chosen).
export const originCountsQuerySchema = z.object(filterFields).refine(validRange, rangeError);

export const bulkDeleteCustomersSchema = z.object({
  codes: z.array(z.string().trim().regex(/^CC-\d{3,}$/i, 'Invalid CityCalls ID')).min(1).max(500),
}).strict();

export const listQuerySchema = z.object({
  ...filterFields,
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.enum(['recent', 'oldest', 'name']).default('recent'),
  status: z.enum(service.CUSTOMER_STATUSES).optional(),
}).refine(validRange, rangeError);

export const exportQuerySchema = z.object({
  ...filterFields,
  sort: z.enum(['recent', 'oldest', 'name']).default('recent'),
  status: z.enum(service.CUSTOMER_STATUSES).optional(),
}).refine(validRange, rangeError);

export const customerStatusSchema = z.object({
  status: z.enum(service.CUSTOMER_STATUS_MOVES),
  note: z.string().trim().min(1, 'Please write a note').max(1000),
  // The call the list showed as the customer's latest.
  registrationId: z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid call').optional(),
}).strict();

const canView = [authMiddleware, requirePermission('customers', 'view'), officeOnly];

router.get(`${BASE}/search`, ...canView, validate(searchQuerySchema, 'query'), handle(async (req, res) => {
  const { q } = req.query as unknown as z.infer<typeof searchQuerySchema>;
  sendSuccess(res, await service.searchCustomers(q), 'Customers found');
}));

// Customers per status (the cards above All Customers), for the same filters as the list.
router.get(`${BASE}/summary`, ...canView, validate(statusCountsQuerySchema, 'query'), handle(async (req, res) => {
  const params = req.query as unknown as z.infer<typeof statusCountsQuerySchema>;
  sendSuccess(res, await service.getCustomerStatusCounts(params), 'Customer summary fetched successfully');
}));

// Customers per brand (CityCalls / HiGlow / ClapPro) and per channel (website / app / office).
router.get(`${BASE}/origin-summary`, ...canView, validate(originCountsQuerySchema, 'query'), handle(async (req, res) => {
  const params = req.query as unknown as z.infer<typeof originCountsQuerySchema>;
  sendSuccess(res, await service.getCustomerOriginCounts(params), 'Customer summary fetched successfully');
}));

// All Customer List → select → Delete: off the list (their calls / bookings stay).
router.post(`${BASE}/bulk-delete`, authMiddleware, requirePermission('customers', 'edit'), officeOnly, superAdminOnly, validate(bulkDeleteCustomersSchema), handle(async (req, res) => {
  const actor = await resolveActor(req.user?.sub);
  const { codes } = req.body as z.infer<typeof bulkDeleteCustomersSchema>;
  const result = await service.deleteCustomers(codes, actor);
  sendSuccess(res, result, `${result.deleted} customer${result.deleted === 1 ? '' : 's'} removed from All Customer List`);
}));

// Every customer matching the filters, as an Excel file.
router.get(`${BASE}/export`, ...canView, validate(exportQuerySchema, 'query'), handle(async (req, res) => {
  const params = req.query as unknown as z.infer<typeof exportQuerySchema>;
  const file = await service.exportCustomersXlsx(params);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="citycalls_customers_${day}.xlsx"`);
  res.send(file);
}));

router.get(BASE, ...canView, validate(listQuerySchema, 'query'), handle(async (req, res) => {
  const params = req.query as unknown as z.infer<typeof listQuerySchema>;
  const { items, pagination } = await service.listCustomers(params);
  const requests = await latestRequestRows(items, viewerOf(req));
  sendSuccess(res, items.map((item, i) => ({ ...item, request: requests[i] })), 'Customers fetched successfully', pagination);
}));

// :key = CityCalls ID (CC-000123) or mobile number.
router.get(`${BASE}/:key`, ...canView, handle(async (req, res) => {
  sendSuccess(res, await service.getCustomerProfile(paramAsString(req.params.key)), 'Customer profile fetched successfully');
}));

// All Customers → Status: moves the customer's latest Service Call (same
// permission as moving a call from the Service Call Section).
router.patch(`${BASE}/:key/status`, authMiddleware, requirePermission('customers', 'edit'), officeOnly, validate(customerStatusSchema), handle(async (req, res) => {
  const actor = await resolveActor(req.user?.sub);
  const body = req.body as z.infer<typeof customerStatusSchema>;
  sendSuccess(res, await service.setCustomerStatus(paramAsString(req.params.key), body, actor), 'Customer status updated');
}));

// Removes the profile from All Customers; their calls / enquiries stay.
router.delete(`${BASE}/:key`, authMiddleware, requirePermission('customers', 'edit'), officeOnly, handle(async (req, res) => {
  const actor = await resolveActor(req.user?.sub);
  await service.deleteCustomer(paramAsString(req.params.key), actor);
  sendSuccess(res, null, 'Customer removed from All Customers');
}));

export default router;
