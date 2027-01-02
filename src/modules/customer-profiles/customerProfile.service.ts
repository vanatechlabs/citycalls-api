import { Model, PipelineStage } from 'mongoose';
import { CallEnquiryModel } from '../call-enquiries/callEnquiry';
import { EnquiryModel } from '../enquiries/enquiry.model';
import { RegistrationModel, RegistrationStatus, takesSpareParts } from '../registrations/registration.model';
import { HELP_NOW_SERVICE_CATEGORY, HIGLOW_SERVICE_CATEGORY, transitionRegistration } from '../registrations/registrations.service';
import { HelpNowQuickBookingModel } from '../websites/help-now/quick-bookings/helpNowQuickBooking.model';
import { ActorSnapshot } from '../../lib/actor';
import { ConflictError, NotFoundError } from '../../lib/errors';
import { buildXlsx, indiaExcelDate, XlsxColumn } from '../../lib/xlsxBuilder';
import { ServiceModel } from '../catalog/catalog.model';
import { MasterModel } from '../config/master.model';
import { businessCategoryOfMaster } from '../skills/businessCategory';
import { SERVICE_REQUEST_STATUSES, ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { CityCallsCustomerModel, CustomerOrigin, ICityCallsCustomer } from './customerProfile.model';
import {
  contactFromCallEnquiry, contactFromRegistration, contactFromWebsiteEnquiry, normalizePhone, recordCustomerContact,
} from './customerProfile.sync';
import { callStateOfJob, jobGroup, jobStatusesIn } from './requestStatus';

// Customer Section: the top-bar search, All Customers and the customer
// profile. Counts and history are read live from Service Calls
// (registrations), jobs (service requests), Call Enquiries and website
// enquiries by mobile number.

const OPEN_STATUSES: RegistrationStatus[] = ['NEW', 'ACTIVE', 'PENDING', 'REOPENED'];
// Profiles still in All Customers (not removed).
const LIVE = { deletedAt: null };
const TIME_ZONE = 'Asia/Kolkata';

// NEW = no service yet (only enquiries), then by how many service calls they've had.
export type CustomerKind = 'NEW' | 'FIRST_TIME' | 'REPEAT' | 'LOYAL';
export function customerKind(services: number): CustomerKind {
  if (services <= 0) return 'NEW';
  if (services === 1) return 'FIRST_TIME';
  return services >= 5 ? 'LOYAL' : 'REPEAT';
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// What the search text looks like: a mobile (part), or words / an ID.
export function parseSearch(raw: string) {
  const q = raw.trim().slice(0, 100);
  const compact = q.replace(/[\s+\-()]/g, '');
  let digits = q.replace(/\D/g, '');
  // "+91 98765…" / "9198765…" (12 digits) / "098765…" (11) → the mobile part.
  if (/^\s*\+\s*91/.test(q) || (digits.length > 10 && digits.startsWith('91'))) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  // Only digits (≥ 4 of them) → also search mobiles.
  const phonePart = digits.length >= 4 && /^\d+$/.test(compact) ? digits.slice(0, 10) : '';
  return { q, rx: new RegExp(escapeRegex(q), 'i'), phonePart, phoneRx: phonePart ? new RegExp(escapeRegex(phonePart)) : null };
}

// ── Per-phone counts (for lists / search results) ──────────────────────────
interface PhoneStats {
  services: number;
  completed: number;
  open: number;
  cancelled: number;
  reopens: number;
  lastServiceAt?: Date;
  // Call Enquiries / website enquiries (Quick Booking + Contact).
  enquiries: number;
  webEnquiries: number;
}

async function statsForPhones(phones: string[]): Promise<Map<string, PhoneStats>> {
  const stats = new Map<string, PhoneStats>();
  if (phones.length === 0) return stats;
  const [registrations, callEnquiries, webEnquiries] = await Promise.all([
    RegistrationModel.aggregate<{ _id: string; total: number; completed: number; open: number; cancelled: number; reopens: number; last: Date }>([
      { $match: { phone: { $in: phones } } },
      {
        $group: {
          _id: '$phone',
          total: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'CLOSED'] }, 1, 0] } },
          open: { $sum: { $cond: [{ $in: ['$status', OPEN_STATUSES] }, 1, 0] } },
          cancelled: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 1, 0] } },
          reopens: {
            $sum: {
              $size: { $filter: { input: { $ifNull: ['$statusHistory', []] }, as: 'h', cond: { $and: [{ $eq: ['$$h.to', 'REOPENED'] }, { $ne: ['$$h.viaJob', true] }] } } },
            },
          },
          last: { $max: '$createdAt' },
        },
      },
    ]),
    CallEnquiryModel.aggregate<{ _id: string; count: number }>([
      { $match: { phone: { $in: phones } } },
      { $group: { _id: '$phone', count: { $sum: 1 } } },
    ]),
    EnquiryModel.aggregate<{ _id: string; count: number }>([
      { $match: { phone: { $in: phones } } },
      { $group: { _id: '$phone', count: { $sum: 1 } } },
    ]),
  ]);
  for (const phone of phones) stats.set(phone, { ...EMPTY_STATS });
  for (const r of registrations) {
    Object.assign(stats.get(r._id)!, {
      services: r.total - r.cancelled,
      completed: r.completed,
      open: r.open,
      cancelled: r.cancelled,
      reopens: r.reopens,
      lastServiceAt: r.last,
    });
  }
  // Jobs booked in the app or made in the CRM count as services too. One made
  // from a call is that call, and a repeat visit is a reopen, not a service.
  for (const [phone, own] of await jobStatsForPhones(phones)) {
    const row = stats.get(phone)!;
    row.services += own.total - own.cancelled;
    row.completed += own.completed;
    row.open += own.total - own.cancelled - own.completed;
    row.cancelled += own.cancelled;
    row.reopens += own.reopens;
    if (own.last && (!row.lastServiceAt || own.last > row.lastServiceAt)) row.lastServiceAt = own.last;
  }
  for (const e of callEnquiries) stats.get(e._id)!.enquiries = e.count;
  for (const e of webEnquiries) stats.get(e._id)!.webEnquiries = e.count;
  return stats;
}

interface JobStats { total: number; completed: number; cancelled: number; reopens: number; last?: Date }

async function jobStatsForPhones(phones: string[]): Promise<Map<string, JobStats>> {
  const profiles = await CityCallsCustomerModel.find({ phone: { $in: phones }, 'customerIds.0': { $exists: true } }).select('phone customerIds').lean();
  if (!profiles.length) return new Map();
  const own = { $and: [{ $ne: ['$isReopen', true] }, { $eq: [{ $type: '$registrationId' }, 'missing'] }] };
  const inGroup = (statuses: string[]) => ({ $sum: { $cond: [{ $and: [own, { $in: ['$status', statuses] }] }, 1, 0] } });
  const rows = await ServiceRequestModel.aggregate<JobStats & { _id: unknown }>([
    { $match: { customerId: { $in: profiles.flatMap((p) => p.customerIds) } } },
    {
      $group: {
        _id: '$customerId',
        total: { $sum: { $cond: [own, 1, 0] } },
        completed: inGroup(jobStatusesIn('COMPLETED')),
        cancelled: inGroup(jobStatusesIn('CANCELLED')),
        reopens: { $sum: { $cond: [{ $eq: ['$isReopen', true] }, 1, 0] } },
        last: { $max: '$createdAt' },
      },
    },
  ]);
  const byCustomer = new Map(rows.map((row) => [String(row._id), row]));
  return new Map(profiles.map((profile) => {
    const sum: JobStats = { total: 0, completed: 0, cancelled: 0, reopens: 0 };
    for (const id of profile.customerIds) {
      const row = byCustomer.get(String(id));
      if (!row) continue;
      sum.total += row.total;
      sum.completed += row.completed;
      sum.cancelled += row.cancelled;
      sum.reopens += row.reopens;
      if (!sum.last || (row.last && row.last > sum.last)) sum.last = row.last;
    }
    return [profile.phone, sum];
  }));
}

const EMPTY_STATS: PhoneStats = { services: 0, completed: 0, open: 0, cancelled: 0, reopens: 0, enquiries: 0, webEnquiries: 0 };

const CUSTOMER_FIELDS = 'customerCode phone name email city state firstSeenAt lastSeenAt lastSource sources';

function withStats<T extends Pick<ICityCallsCustomer, 'phone'>>(customer: T, stats?: PhoneStats) {
  const s = stats ?? EMPTY_STATS;
  return { ...customer, stats: s, kind: customerKind(s.services) };
}

// ── Top-bar search ─────────────────────────────────────────────────────────
const SEARCH_LIMIT = 8;

export interface SearchMatch {
  // What the text matched, e.g. "Reg No CC2026100705" / "Mobile" / "Name".
  matchedOn: string;
  exact: boolean;
}

// Finds customers by CityCalls ID, mobile, name, email, a Service Call's
// registration number, a Call Enquiry number or a website enquiry's
// reference (Quick Booking / Contact). A number found only on a call /
// enquiry (no profile yet) gets its profile made on the spot; removed
// profiles stay out.
export async function searchCustomers(raw: string) {
  const { q, rx, phonePart, phoneRx } = parseSearch(raw);
  if (q.length < 2) return [];
  const upper = q.toUpperCase();

  const [customers, registrations, callEnquiries, webEnquiries] = await Promise.all([
    CityCallsCustomerModel.find({
      ...LIVE,
      $or: [
        { customerCode: rx }, { name: rx }, { email: rx },
        ...(phoneRx ? [{ phone: phoneRx }, { altPhone: phoneRx }] : []),
      ],
    }).sort({ lastSeenAt: -1 }).limit(SEARCH_LIMIT).select(CUSTOMER_FIELDS).lean(),
    RegistrationModel.find({
      $or: [
        { registrationNo: rx }, { email: rx }, { fullName: rx },
        ...(phoneRx ? [{ phone: phoneRx }, { altPhone: phoneRx }] : []),
      ],
    }).sort({ createdAt: -1 }).limit(SEARCH_LIMIT).select('registrationNo phone fullName email altPhone address city state pincode createdAt').lean(),
    CallEnquiryModel.find({ $or: [{ enquiryNo: rx }, ...(phoneRx ? [{ phone: phoneRx }] : [])] })
      .sort({ createdAt: -1 }).limit(5).select('enquiryNo phone name createdAt').lean(),
    EnquiryModel.find({ $or: [{ referenceNo: rx }, { email: rx }, ...(phoneRx ? [{ phone: phoneRx }] : [])] })
      .sort({ createdAt: -1 }).limit(5).select('referenceNo phone name email location createdAt').lean(),
  ]);

  const matches = new Map<string, SearchMatch>();
  const note = (phone: string, matchedOn: string, exact: boolean) => {
    const current = matches.get(phone);
    if (!current || (exact && !current.exact)) matches.set(phone, { matchedOn, exact });
  };
  for (const c of customers) {
    if (c.customerCode === upper) note(c.phone, 'CityCalls ID', true);
    else if (phonePart && c.phone === phonePart) note(c.phone, 'Mobile', true);
    else if (rx.test(c.customerCode)) note(c.phone, 'CityCalls ID', false);
    else if (phoneRx && (phoneRx.test(c.phone) || phoneRx.test(c.altPhone ?? ''))) note(c.phone, 'Mobile', false);
    else if (rx.test(c.name)) note(c.phone, 'Name', c.name.toLowerCase() === q.toLowerCase());
    else note(c.phone, 'Email', c.email === q.toLowerCase());
  }
  for (const r of registrations) {
    if (rx.test(r.registrationNo)) note(r.phone, `Reg No ${r.registrationNo}`, r.registrationNo.toUpperCase() === upper);
    else if (r.email && rx.test(r.email)) note(r.phone, 'Email', r.email === q.toLowerCase());
    else if (phoneRx) note(r.phone, 'Mobile', r.phone === phonePart);
    else note(r.phone, 'Name', false);
  }
  for (const e of callEnquiries) {
    note(e.phone, rx.test(e.enquiryNo) ? `Enquiry ${e.enquiryNo}` : 'Mobile', e.enquiryNo.toUpperCase() === upper || e.phone === phonePart);
  }
  for (const e of webEnquiries) {
    if (rx.test(e.referenceNo)) note(e.phone, `Enquiry ${e.referenceNo}`, e.referenceNo.toUpperCase() === upper);
    else if (e.email && rx.test(e.email)) note(e.phone, 'Email', e.email === q.toLowerCase());
    else note(e.phone, 'Mobile', e.phone === phonePart);
  }

  // Numbers found only on calls / enquiries: load (or make) their profiles.
  const found = new Map(customers.map((c) => [c.phone, c as Record<string, unknown> & { phone: string; lastSeenAt: Date }]));
  const missing = [...matches.keys()].filter((phone) => !found.has(phone));
  if (missing.length) {
    const more = await CityCallsCustomerModel.find({ phone: { $in: missing } }).select(`${CUSTOMER_FIELDS} deletedAt`).lean();
    const removed = new Set(more.filter((c) => c.deletedAt).map((c) => c.phone));
    for (const c of more) if (!c.deletedAt) found.set(c.phone, c);
    for (const phone of missing.filter((p) => !found.has(p) && !removed.has(p))) {
      const registration = registrations.find((r) => r.phone === phone);
      const callEnquiry = callEnquiries.find((e) => e.phone === phone);
      const webEnquiry = webEnquiries.find((e) => e.phone === phone);
      const contact = registration ? contactFromRegistration(registration)
        : callEnquiry ? contactFromCallEnquiry(callEnquiry)
        : webEnquiry ? contactFromWebsiteEnquiry(webEnquiry) : null;
      const made = contact ? await recordCustomerContact(contact) : null;
      if (made && !made.deletedAt) found.set(made.phone, made.toObject());
    }
  }

  const ordered = [...matches.entries()]
    .filter(([phone]) => found.has(phone))
    .sort(([pa, a], [pb, b]) => Number(b.exact) - Number(a.exact) || found.get(pb)!.lastSeenAt.getTime() - found.get(pa)!.lastSeenAt.getTime())
    .slice(0, SEARCH_LIMIT);
  const stats = await statsForPhones(ordered.map(([phone]) => phone));
  return ordered.map(([phone, match]) => {
    const { customerCode, name, email, city, lastSeenAt } = found.get(phone)! as unknown as ICityCallsCustomer;
    return { ...withStats({ customerCode, phone, name, email, city, lastSeenAt }, stats.get(phone)), ...match };
  });
}

// ── All Customers ──────────────────────────────────────────────────────────
// A customer's status on All Customers is their latest Service Call's status
// (Pending split into Pending / Pending Parts). With no call yet they are an
// open enquiry (ENQUIRY_OPEN) — until closed from All Customers
// (ENQUIRY_CLOSED); a later enquiry opens it again.
export const CUSTOMER_STATUSES = ['NEW', 'ACTIVE', 'PENDING', 'PART_PENDING', 'REOPENED', 'CLOSED', 'CANCELLED', 'ENQUIRY_OPEN', 'ENQUIRY_CLOSED'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];
// What a customer can be moved to from All Customers (CLOSED also closes an open enquiry, as before).
export const CUSTOMER_STATUS_MOVES = ['ACTIVE', 'PENDING', 'PART_PENDING', 'REOPENED', 'CLOSED', 'CANCELLED', 'ENQUIRY_CLOSED'] as const;
export type CustomerStatusMove = (typeof CUSTOMER_STATUS_MOVES)[number];


// All Customers → website filter: CityCalls, HiGlow or ClapPro (the Help Now site).
export const CUSTOMER_WEBSITES = ['CITY_CALLS', 'HIGLOW', 'HELP_NOW'] as const;
export type CustomerWebsite = (typeof CUSTOMER_WEBSITES)[number];

export interface CustomerFilterParams {
  q?: string;
  from?: string;
  to?: string;
  dateField?: 'lastSeenAt' | 'firstSeenAt';
  website?: CustomerWebsite;
  // Where the customer is known from; someone known from two places matches both.
  source?: CustomerOrigin;
}

export interface ListCustomersParams extends CustomerFilterParams {
  page: number;
  limit: number;
  sort: 'recent' | 'oldest' | 'name';
  status?: CustomerStatus;
}

// "2026-10-01".."2026-10-15" → whole days in India time.
export function dateRangeFilter(from?: string, to?: string) {
  if (!from && !to) return null;
  return {
    ...(from ? { $gte: new Date(`${from}T00:00:00.000+05:30`) } : {}),
    ...(to ? { $lte: new Date(`${to}T23:59:59.999+05:30`) } : {}),
  };
}

const SORTS = { recent: { lastSeenAt: -1 }, oldest: { firstSeenAt: 1 }, name: { name: 1 } } as const;

// ── Website tabs ───────────────────────────────────────────────────────────
// Each customer is under the website of their newest booking or enquiry — the
// one their row shows — so CityCalls never lists a HiGlow appointment or a
// ClapPro "Book Now". HiGlow / Help Now calls carry their own service category;
// an app or office job goes by its service's line of business; the rest is CityCalls.

const websiteOfCategory = (category?: string | null): CustomerWebsite =>
  category === HIGLOW_SERVICE_CATEGORY ? 'HIGLOW' : category === HELP_NOW_SERVICE_CATEGORY ? 'HELP_NOW' : 'CITY_CALLS';
const WEBSITE_OF_BUSINESS: Record<string, CustomerWebsite> = { HIGLOW: 'HIGLOW', CLAPPRO: 'HELP_NOW' };

/** The newest job of each customer, with the website its service belongs to. */
async function jobWebsites(): Promise<{ phone: string; website: CustomerWebsite; at: Date }[]> {
  const [groups, categories] = await Promise.all([
    ServiceRequestModel.aggregate<{ _id: { customerId: unknown; serviceId: unknown }; at: Date }>([
      { $group: { _id: { customerId: '$customerId', serviceId: '$serviceId' }, at: { $max: '$createdAt' } } },
    ]),
    MasterModel.find({ masterType: 'SERVICE_CATEGORY' }).select('key label meta').lean(),
  ]);
  if (!groups.length) return [];
  const ownCategories = new Map(categories.flatMap((c) => {
    const website = WEBSITE_OF_BUSINESS[businessCategoryOfMaster(c)];
    return website ? [[String(c._id), website] as const] : [];
  }));
  const services = ownCategories.size
    ? await ServiceModel.find({ categoryId: { $in: [...ownCategories.keys()] } }).select('_id categoryId').lean()
    : [];
  const websiteOfService = new Map(services.map((s) => [String(s._id), ownCategories.get(String(s.categoryId))!]));
  const customerIds = [...new Set(groups.map((g) => String(g._id.customerId)))];
  const profiles = await CityCallsCustomerModel.find({ customerIds: { $in: customerIds } }).select('phone customerIds').lean();
  const phoneOf = new Map(profiles.flatMap((p) => (p.customerIds ?? []).map((id) => [String(id), p.phone] as const)));
  return groups.flatMap((g) => {
    const phone = phoneOf.get(String(g._id.customerId));
    return phone ? [{ phone, website: websiteOfService.get(String(g._id.serviceId)) ?? 'CITY_CALLS', at: g.at }] : [];
  });
}

// The tabs and their numbers read this several times per page; bookings arriving in between show up within seconds.
const WEBSITE_CACHE_MS = 15_000;
let websiteCache: { at: number; byPhone: Promise<Map<string, CustomerWebsite>> } | null = null;

/** Mobile number → the website of that customer's newest booking or enquiry. */
function websiteByPhone(): Promise<Map<string, CustomerWebsite>> {
  if (websiteCache && Date.now() - websiteCache.at < WEBSITE_CACHE_MS) return websiteCache.byPhone;
  const byPhone = (async () => {
    type Group = { _id: { phone?: string | null; key?: string | null }; at: Date };
    const newestBy = (field: string): PipelineStage[] => [{ $group: { _id: { phone: '$phone', key: `$${field}` }, at: { $max: '$createdAt' } } }];
    const [calls, callEnquiries, webEnquiries, helpNow, jobs] = await Promise.all([
      RegistrationModel.aggregate<Group>(newestBy('serviceCategory')),
      CallEnquiryModel.aggregate<Group>(newestBy('serviceCategory')),
      EnquiryModel.aggregate<Group>(newestBy('type')),
      HelpNowQuickBookingModel.aggregate<Group>([{ $group: { _id: { phone: '$phone' }, at: { $max: '$createdAt' } } }]),
      jobWebsites(),
    ]);
    const newest = new Map<string, { website: CustomerWebsite; at: number }>();
    const put = (raw: string | null | undefined, website: CustomerWebsite, at: Date) => {
      const phone = raw ? normalizePhone(raw) : null;
      if (!phone) return;
      const time = new Date(at).getTime();
      const seen = newest.get(phone);
      if (!seen || time > seen.at) newest.set(phone, { website, at: time });
    };
    for (const g of [...calls, ...callEnquiries]) put(g._id.phone, websiteOfCategory(g._id.key), g.at);
    for (const g of webEnquiries) put(g._id.phone, g._id.key === 'HIGLOW_QUICK_BOOKING' ? 'HIGLOW' : 'CITY_CALLS', g.at);
    for (const g of helpNow) put(g._id.phone, 'HELP_NOW', g.at);
    for (const j of jobs) put(j.phone, j.website, j.at);
    return new Map([...newest].map(([phone, { website }]) => [phone, website]));
  })();
  websiteCache = { at: Date.now(), byPhone };
  byPhone.catch(() => { websiteCache = null; });
  return byPhone;
}

async function phonesForWebsite(website: CustomerWebsite) {
  return [...await websiteByPhone()].filter(([, w]) => w === website).map(([phone]) => phone);
}

// Live profiles matching the search text, date range and website.
async function customerFilter({ q, from, to, dateField = 'lastSeenAt', website, source }: CustomerFilterParams) {
  const range = dateRangeFilter(from, to);
  const base = {
    ...LIVE,
    ...(range ? { [dateField]: range } : {}),
    ...(website ? { phone: { $in: await phonesForWebsite(website) } } : {}),
    ...(source ? { sources: source } : {}),
  };
  if (!q || q.trim().length < 1) return base;
  const { rx, phoneRx } = parseSearch(q);
  // A Service Call / Call Enquiry / website enquiry number finds its customer too.
  const [regPhones, callPhones, webPhones, jobs] = await Promise.all([
    RegistrationModel.distinct('phone', { registrationNo: rx }),
    CallEnquiryModel.distinct('phone', { enquiryNo: rx }),
    EnquiryModel.distinct('phone', { referenceNo: rx }),
    ServiceRequestModel.find({ number: rx }).select('customerId').limit(200).lean(),
  ]);
  const byNumber = [...new Set([...regPhones, ...callPhones, ...webPhones])].slice(0, 200);
  return {
    ...base,
    $or: [
      { customerCode: rx }, { name: rx }, { email: rx }, { city: rx },
      ...(phoneRx ? [{ phone: phoneRx }, { altPhone: phoneRx }] : []),
      ...(byNumber.length ? [{ phone: { $in: byNumber } }] : []),
      ...(jobs.length ? [{ customerIds: { $in: jobs.map((job) => job.customerId) } }] : []),
    ],
  };
}

// A job's status in the words of a call, as an aggregation expression.
const jobStatusAsCall = {
  $switch: {
    branches: CUSTOMER_STATUSES.map((status) => {
      const matches = (isReopen: boolean) => SERVICE_REQUEST_STATUSES.filter((job) => {
        const state = callStateOfJob({ status: job, isReopen });
        return (state.partPending ? 'PART_PENDING' : state.status) === status;
      });
      return {
        case: { $in: ['$latestJob.status', { $cond: [{ $eq: ['$latestJob.isReopen', true] }, matches(true), matches(false)] }] },
        then: status,
      };
    }),
    default: 'ACTIVE',
  },
};

// Adds `status` (CUSTOMER_STATUSES) to each profile from their latest call or
// job, whichever is newer. (A job made from a call is newer than that call.)
const STATUS_STAGES: PipelineStage[] = [
  {
    $lookup: {
      from: RegistrationModel.collection.name,
      let: { phone: '$phone' },
      pipeline: [
        { $match: { $expr: { $eq: ['$phone', '$$phone'] } } },
        { $sort: { createdAt: -1, _id: -1 } },
        { $limit: 1 },
        { $project: { status: 1, partPending: 1, createdAt: 1 } },
      ],
      as: 'latestCall',
    },
  },
  {
    $lookup: {
      from: ServiceRequestModel.collection.name,
      localField: 'customerIds',
      foreignField: 'customerId',
      pipeline: [{ $sort: { createdAt: -1, _id: -1 } }, { $limit: 1 }, { $project: { status: 1, isReopen: 1, createdAt: 1, number: 1 } }],
      as: 'latestJob',
    },
  },
  { $set: { latestCall: { $arrayElemAt: ['$latestCall', 0] }, latestJob: { $arrayElemAt: ['$latestJob', 0] } } },
  {
    $set: {
      status: {
        $cond: [
          { $and: [{ $ifNull: ['$latestJob', false] }, { $gt: ['$latestJob.createdAt', '$latestCall.createdAt'] }] },
          jobStatusAsCall,
          {
            $cond: [
              { $ifNull: ['$latestCall', false] },
              {
                $cond: [
                  { $and: [{ $eq: ['$latestCall.status', 'PENDING'] }, { $eq: ['$latestCall.partPending', true] }] },
                  'PART_PENDING',
                  '$latestCall.status',
                ],
              },
              // No call yet: an enquiry, closed only when closed here after their latest one.
              { $cond: [{ $gte: ['$enquiryClosed.at', '$lastSeenAt'] }, 'ENQUIRY_CLOSED', 'ENQUIRY_OPEN'] },
            ],
          },
        ],
      },
    },
  },
  { $unset: 'latestCall' },
];

const ROW_FIELDS = {
  customerCode: 1, phone: 1, name: 1, email: 1, city: 1, state: 1, pincode: 1,
  firstSeenAt: 1, lastSeenAt: 1, lastSource: 1, sources: 1, createdAt: 1, status: 1,
  'latestJob._id': 1, 'latestJob.number': 1, 'latestJob.status': 1, 'latestJob.createdAt': 1,
};

type CustomerRow = Pick<ICityCallsCustomer, 'customerCode' | 'phone' | 'name' | 'email' | 'city' | 'state' | 'pincode' | 'firstSeenAt' | 'lastSeenAt' | 'lastSource' | 'sources' | 'createdAt'> & {
  _id: unknown;
  status: CustomerStatus;
  latestJob?: { _id: unknown; number: string; status: string; createdAt: Date };
};

// Where the customer's latest call / enquiry came from, and who added it.
export interface CustomerSource {
  kind: 'WEBSITE' | 'ADD_NEW_CALL' | 'CALL_ENQUIRY' | 'MOBILE_APP' | 'CRM';
  label: string;
  // e.g. "Quick Booking", "Just Dial", "Help Now booking".
  detail?: string;
  // Registration / enquiry number.
  ref?: string;
  // The admin who added it (calls / enquiries added in the panel).
  by?: string;
  at: Date;
}

export interface LatestCall {
  _id: unknown;
  registrationNo: string;
  serviceName: string;
  // Its Navbar menu (e.g. "Home Appliance", "HiGlow") — Pending Parts is for appliances only.
  serviceCategory?: string;
  status: RegistrationStatus;
  partPending?: boolean;
  createdAt: Date;
}

// Each phone's latest document in a collection, with only `fields`.
function latestByPhone<T>(model: Model<any>, phones: string[], fields: Record<string, 1>) { // eslint-disable-line @typescript-eslint/no-explicit-any
  return model.aggregate<{ _id: string; doc: T }>([
    { $match: { phone: { $in: phones } } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $project: { phone: 1, createdAt: 1, ...fields } },
    { $group: { _id: '$phone', doc: { $first: '$$ROOT' } } },
  ]);
}

type RegistrationDoc = LatestCall & { source: 'ADMIN' | 'WEBSITE'; serviceCategory?: string; createdBy?: { name: string }; createdAt: Date };
type CallEnquiryDoc = { enquiryNo: string; source: string; createdBy?: { name: string }; createdAt: Date };
type WebEnquiryDoc = { referenceNo: string; type: 'QUICK_BOOKING' | 'CONTACT' | 'HIGLOW_QUICK_BOOKING'; createdAt: Date };
type HelpNowBookingDoc = { referenceNo: string; createdAt: Date };

async function activityForPhones(phones: string[]) {
  const out = new Map<string, { latestCall: LatestCall | null; source: CustomerSource | null }>();
  if (phones.length === 0) return out;
  const [calls, callEnquiries, webEnquiries, helpNowBookings] = await Promise.all([
    latestByPhone<RegistrationDoc>(RegistrationModel, phones, {
      registrationNo: 1, serviceName: 1, serviceCategory: 1, status: 1, partPending: 1, source: 1, createdBy: 1,
    }),
    latestByPhone<CallEnquiryDoc>(CallEnquiryModel, phones, { enquiryNo: 1, source: 1, createdBy: 1 }),
    latestByPhone<WebEnquiryDoc>(EnquiryModel, phones, { referenceNo: 1, type: 1 }),
    latestByPhone<HelpNowBookingDoc>(HelpNowQuickBookingModel, phones, { referenceNo: 1 }),
  ]);
  const byPhone = <T>(rows: { _id: string; doc: T }[]) => new Map(rows.map((r) => [r._id, r.doc]));
  const [callMap, enquiryMap, webMap, helpNowMap] = [byPhone(calls), byPhone(callEnquiries), byPhone(webEnquiries), byPhone(helpNowBookings)];

  for (const phone of phones) {
    const call = callMap.get(phone);
    const options: CustomerSource[] = [];
    if (call) {
      options.push(call.source === 'WEBSITE'
        ? { kind: 'WEBSITE', label: 'Website', detail: call.serviceCategory === HELP_NOW_SERVICE_CATEGORY ? 'Help Now booking' : call.serviceCategory === HIGLOW_SERVICE_CATEGORY ? 'HiGlow booking' : 'Online booking', ref: call.registrationNo, at: call.createdAt }
        : { kind: 'ADD_NEW_CALL', label: 'Add New Call', ref: call.registrationNo, by: call.createdBy?.name, at: call.createdAt });
    }
    const enquiry = enquiryMap.get(phone);
    if (enquiry) options.push({ kind: 'CALL_ENQUIRY', label: 'Call Enquiry', detail: enquiry.source, ref: enquiry.enquiryNo, by: enquiry.createdBy?.name, at: enquiry.createdAt });
    const web = webMap.get(phone);
    if (web) options.push({ kind: 'WEBSITE', label: 'Website', detail: web.type === 'QUICK_BOOKING' ? 'Quick Booking' : web.type === 'HIGLOW_QUICK_BOOKING' ? 'HiGlow Quick Booking' : 'Contact form', ref: web.referenceNo, at: web.createdAt });
    const helpNow = helpNowMap.get(phone);
    if (helpNow) options.push({ kind: 'WEBSITE', label: 'Website', detail: 'Help Now Quick Book', ref: helpNow.referenceNo, at: helpNow.createdAt });

    const source = options.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())[0] ?? null;
    out.set(phone, {
      latestCall: call
        ? { _id: call._id, registrationNo: call.registrationNo, serviceName: call.serviceName, serviceCategory: call.serviceCategory, status: call.status, partPending: !!call.partPending, createdAt: call.createdAt }
        : null,
      source,
    });
  }
  return out;
}

// Someone with no call or enquiry on record came from the app or was added by the office.
function sourceWithoutCalls(customer: Pick<CustomerRow, 'sources' | 'createdAt' | 'firstSeenAt'>, job?: CustomerRow['latestJob']): CustomerSource | null {
  const at = job?.createdAt ?? customer.firstSeenAt;
  if (customer.sources?.includes('MOBILE_APP')) return { kind: 'MOBILE_APP', label: 'Mobile App', ref: job?.number, at };
  return customer.sources?.includes('CRM') ? { kind: 'CRM', label: 'CRM', ref: job?.number, at } : null;
}

export async function listCustomers({ page, limit, sort, status, ...filterParams }: ListCustomersParams) {
  const filter = await customerFilter(filterParams);
  const window: PipelineStage.FacetPipelineStage[] = [{ $sort: { ...SORTS[sort], _id: -1 } }, { $skip: (page - 1) * limit }, { $limit: limit }];
  // A status filter needs every match's status first; otherwise only this page's rows.
  const pipeline: PipelineStage[] = status
    ? [{ $match: filter }, ...STATUS_STAGES, { $match: { status } }, { $facet: { total: [{ $count: 'n' }], rows: [...window, { $project: ROW_FIELDS }] } }]
    : [{ $match: filter }, { $facet: { total: [{ $count: 'n' }], rows: [...window, ...(STATUS_STAGES as PipelineStage.FacetPipelineStage[]), { $project: ROW_FIELDS }] } }];
  const [result] = await CityCallsCustomerModel.aggregate<{ total: { n: number }[]; rows: CustomerRow[] }>(pipeline);
  const total = result?.total[0]?.n ?? 0;
  const customers = result?.rows ?? [];

  const phones = customers.map((c) => c.phone);
  const [stats, activity] = await Promise.all([statsForPhones(phones), activityForPhones(phones)]);
  return {
    items: customers.map(({ latestJob, ...c }) => {
      const { latestCall = null, source = null } = activity.get(c.phone) ?? {};
      return {
        ...withStats(c, stats.get(c.phone)),
        sources: c.sources ?? [],
        latestCall,
        // Only when it is their latest request; then the status is the job's and changes there.
        latestJob: latestJob && (!latestCall || latestJob.createdAt > latestCall.createdAt) ? latestJob : null,
        source: source ?? sourceWithoutCalls(c, latestJob),
      };
    }),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

// Cards above All Customers: how many customers are in each status, for the
// current search and dates.
export async function getCustomerStatusCounts(params: CustomerFilterParams) {
  const filter = await customerFilter(params);
  const rows = await CityCallsCustomerModel.aggregate<{ _id: CustomerStatus; n: number }>([
    { $match: filter },
    ...STATUS_STAGES,
    { $group: { _id: '$status', n: { $sum: 1 } } },
  ]);
  const counts = Object.fromEntries(CUSTOMER_STATUSES.map((s) => [s, 0])) as Record<CustomerStatus, number>;
  for (const row of rows) counts[row._id] = row.n;
  return { total: rows.reduce((sum, row) => sum + row.n, 0), ...counts };
}

// All Customer List filters: how many customers each brand (CityCalls, HiGlow,
// ClapPro) and each channel (website, app, office) has, for the current search
// and dates — a brand's count with the channel as chosen and the other way
// round. Someone who used two of them is counted under both.
export async function getCustomerOriginCounts(params: CustomerFilterParams) {
  const { website, source, ...rest } = params;
  const count = async (extra: Pick<CustomerFilterParams, 'website' | 'source'>) =>
    CityCallsCustomerModel.countDocuments(await customerFilter({ ...rest, ...extra }));
  const [total, cityCalls, higlow, helpNow, allChannels, web, app, office] = await Promise.all([
    count({ source }), count({ source, website: 'CITY_CALLS' }), count({ source, website: 'HIGLOW' }), count({ source, website: 'HELP_NOW' }),
    count({ website }), count({ website, source: 'WEBSITE' }), count({ website, source: 'MOBILE_APP' }), count({ website, source: 'CRM' }),
  ]);
  return {
    brands: { ALL: total, CITY_CALLS: cityCalls, HIGLOW: higlow, HELP_NOW: helpNow },
    channels: { ALL: allChannels, WEBSITE: web, MOBILE_APP: app, CRM: office },
  };
}

// All Customers → Status: moves the customer's latest call (the one the
// list showed — registrationId — so a call that came in meanwhile isn't
// changed by mistake). A New Enquiry with no call can only be closed: their
// open Call Enquiries and website enquiries are closed with it.
export async function setCustomerStatus(
  key: string,
  { status, note, registrationId }: { status: CustomerStatusMove; note: string; registrationId?: string },
  actor: ActorSnapshot,
) {
  const customer = await findCustomer(key);
  const latest = await RegistrationModel.findOne({ phone: customer.phone }).sort({ createdAt: -1, _id: -1 }).select('_id createdAt serviceCategory').lean();
  // Their status is their latest request's; when that is a job, the job is what has to move.
  const job = await ServiceRequestModel.findOne({ customerId: { $in: customer.customerIds ?? [] } }).sort({ createdAt: -1 }).select('number createdAt').lean();
  if (job && (!latest || job.createdAt > latest.createdAt)) {
    throw new ConflictError(`This customer's latest request is job ${job.number}. Change that job from the Requests list; the customer's status follows it.`, 'CALL_FOLLOWS_JOB');
  }
  if (!latest) {
    if (registrationId) throw new ConflictError('This call is no longer on record — refresh the list and try again.');
    if (status !== 'ENQUIRY_CLOSED' && status !== 'CLOSED') throw new ConflictError('No service call yet — an open enquiry can only be closed. Add a new call to move it further.');
    const now = new Date();
    const open = { phone: customer.phone, status: { $in: ['PENDING', 'CONTACTED'] } };
    await Promise.all([
      CityCallsCustomerModel.updateOne({ _id: customer._id }, { $set: { enquiryClosed: { at: now, by: actor, note } } }),
      CallEnquiryModel.updateMany({ phone: customer.phone, status: 'OPEN' }, { $set: { status: 'CLOSED', updatedBy: actor } }),
      EnquiryModel.updateMany(open, { $set: { status: 'RESOLVED', statusUpdatedBy: actor, statusUpdatedAt: now } }),
      HelpNowQuickBookingModel.updateMany(open, { $set: { status: 'RESOLVED', statusUpdatedBy: actor, statusUpdatedAt: now } }),
    ]);
    return { status: 'ENQUIRY_CLOSED' as CustomerStatus, registration: null };
  }
  if (registrationId && String(latest._id) !== registrationId) {
    throw new ConflictError('A newer call came in for this customer — refresh the list and try again.');
  }
  if (status === 'ENQUIRY_CLOSED') throw new ConflictError('This customer has a service call — move the call instead.');
  if (status === 'PART_PENDING' && !takesSpareParts(latest.serviceCategory)) {
    throw new ConflictError('Pending Parts is only for Home Appliance calls.');
  }
  const partPending = status === 'PART_PENDING';
  const registration = await transitionRegistration(String(latest._id), partPending ? 'PENDING' : status, note, actor, partPending);
  return { status, registration: { _id: registration._id, registrationNo: registration.registrationNo, status: registration.status, partPending: !!registration.partPending } };
}

// ── Excel ──────────────────────────────────────────────────────────────────
const EXPORT_LIMIT = 20_000;
const STATUS_LABELS: Record<CustomerStatus, string> = {
  NEW: 'New', ACTIVE: 'Open', PENDING: 'Pending', PART_PENDING: 'Pending Parts', REOPENED: 'Reopened', CLOSED: 'Closed', CANCELLED: 'Cancelled',
  ENQUIRY_OPEN: 'Enquiry Open', ENQUIRY_CLOSED: 'Enquiry Closed',
};
const KIND_LABELS: Record<CustomerKind, string> = { NEW: 'New / Enquiry only', FIRST_TIME: 'First-time', REPEAT: 'Repeat', LOYAL: 'Loyal' };

// Same colours as the status and type badges in the admin list.
const STATUS_COLORS: Record<string, [string, string]> = {
  New: ['E0F2FE', '0369A1'], 'Enquiry Open': ['EDE9FE', '6D28D9'], 'Enquiry Closed': ['F1F5F9', '475569'], Open: ['E0E7FF', '4338CA'], Pending: ['FEF3C7', 'B45309'],
  'Pending Parts': ['FFEDD5', 'C2410C'], Reopened: ['F3E8FF', '7E22CE'], Closed: ['DCFCE7', '15803D'], Cancelled: ['FEE2E2', 'B91C1C'],
};
const KIND_COLORS: Record<string, [string, string]> = {
  'New / Enquiry only': ['F1F5F9', '475569'], 'First-time': ['E0F2FE', '0369A1'], Repeat: ['DCFCE7', '15803D'], Loyal: ['FEF3C7', 'B45309'],
};

// Every customer matching the list's filters (not just one page), as .xlsx.
export async function exportCustomersXlsx(params: Omit<ListCustomersParams, 'page' | 'limit'>) {
  const { items } = await listCustomers({ ...params, page: 1, limit: EXPORT_LIMIT });
  const center = (header: string, colors?: XlsxColumn['colors']): XlsxColumn => ({ header, align: 'center', colors });
  const columns: (string | XlsxColumn)[] = [
    center('S.No'), 'CC ID', 'Name', 'Mobile', 'Email', 'City', center('Status', STATUS_COLORS), 'Latest Call', 'Source', 'Source Detail', 'Added By', 'Added On',
    center('Type', KIND_COLORS), center('Services'), center('Reopens'), center('Call Enquiries'), center('Web Enquiries'), 'Last Activity', 'Customer Since',
  ];
  const rows = items.map((c, i) => [
    i + 1,
    c.customerCode,
    c.name,
    c.phone,
    c.email ?? '',
    c.city ?? '',
    STATUS_LABELS[c.status],
    c.latestCall ? `${c.latestCall.registrationNo} · ${c.latestCall.serviceName}` : '',
    c.source?.label ?? '',
    [c.source?.detail, c.source?.ref].filter(Boolean).join(' · '),
    c.source?.by ?? (c.source?.kind === 'WEBSITE' ? 'Online' : ''),
    indiaExcelDate(c.source?.at),
    KIND_LABELS[c.kind],
    c.stats.services,
    c.stats.reopens,
    c.stats.enquiries,
    c.stats.webEnquiries,
    indiaExcelDate(c.lastSeenAt),
    indiaExcelDate(c.firstSeenAt),
  ]);
  return buildXlsx(columns, rows, { title: 'Customers' });
}

// "2026-09" for a date, in India time.
export function monthKey(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit' }).formatToParts(date);
  return `${parts.find((p) => p.type === 'year')!.value}-${parts.find((p) => p.type === 'month')!.value}`;
}

// ── Profile ────────────────────────────────────────────────────────────────
// By CityCalls ID ("CC-000123") or mobile number.
async function findCustomer(key: string) {
  const phone = normalizePhone(key);
  const customer = phone
    ? await CityCallsCustomerModel.findOne({ ...LIVE, phone }).select('-deletedAt -deletedBy').lean()
    : await CityCallsCustomerModel.findOne({ ...LIVE, customerCode: key.trim().toUpperCase() }).select('-deletedAt -deletedBy').lean();
  if (!customer) throw new NotFoundError('Customer not found');
  return customer;
}

type CountRow = { count: number; completed: number; reopens: number; lastAt?: Date };

export async function getCustomerProfile(key: string) {
  const customer = await findCustomer(key);
  const phone = customer.phone;

  const [registrations, callEnquiries, websiteEnquiries, jobs] = await Promise.all([
    RegistrationModel.find({ phone })
      .sort({ createdAt: -1 })
      .select('registrationNo source fullName email address city state pincode serviceName serviceCategory brand applianceType capacity issues status statusHistory preferredDate timeSlot couponCode createdAt')
      .lean(),
    CallEnquiryModel.find({ phone }).sort({ createdAt: -1 }).select('enquiryNo name serviceName serviceCategory source status registrationId registrationNo remarks createdAt').lean(),
    EnquiryModel.find({ phone }).sort({ createdAt: -1 }).select('referenceNo type services subject status createdAt').lean(),
    ServiceRequestModel.find({ customerId: { $in: customer.customerIds ?? [] }, registrationId: { $exists: false } })
      .sort({ createdAt: -1 }).select('number source serviceId status isReopen addressSnapshot scheduledDate scheduledSlot completedAt createdAt').lean(),
  ]);
  const catalogue = new Map((await ServiceModel.find({ _id: { $in: jobs.map((job) => job.serviceId) } }).select('name').lean()).map((service) => [String(service._id), service.name]));

  const services = registrations.map((r) => {
    const history = r.statusHistory ?? [];
    // Reopened through its job: the repeat visit is counted as a job of its own.
    const reopens = history.filter((h) => h.to === 'REOPENED' && !h.viaJob).length;
    const closed = [...history].reverse().find((h) => h.to === 'CLOSED');
    return {
      _id: r._id,
      registrationNo: r.registrationNo,
      source: r.source,
      serviceName: r.serviceName,
      serviceCategory: r.serviceCategory ?? '',
      brand: r.brand ?? '',
      applianceType: r.applianceType ?? '',
      issues: r.issues ?? [],
      status: r.status,
      reopens,
      createdAt: r.createdAt,
      preferredDate: r.preferredDate,
      timeSlot: r.timeSlot,
      closedAt: r.status === 'CLOSED' ? closed?.at : undefined,
      couponCode: r.couponCode,
      city: r.city,
    };
  });
  const active = services.filter((s) => s.status !== 'CANCELLED');
  // App bookings and jobs made in the CRM. One made from a call is already in
  // `services`; a repeat visit belongs to the job it repeats.
  const bookings = jobs.map((job) => ({
    _id: job._id,
    number: job.number,
    source: job.source === 'CUSTOMER_APP' ? 'MOBILE_APP' : job.isReopen ? 'REOPEN' : 'CRM',
    serviceName: catalogue.get(String(job.serviceId)) ?? 'Service',
    status: job.status,
    statusGroup: jobGroup(job.status),
    scheduledDate: job.scheduledDate,
    scheduledSlot: job.scheduledSlot,
    completedAt: job.completedAt,
    createdAt: job.createdAt,
    city: job.addressSnapshot.city,
  }));
  const firstVisits = bookings.filter((b) => b.source !== 'REOPEN');
  const liveBookings = firstVisits.filter((b) => b.statusGroup !== 'CANCELLED');

  // Times each service / category / brand was booked (cancelled calls left out).
  const group = (keyOf: (s: (typeof services)[number]) => string) => {
    const rows = new Map<string, CountRow & { name: string; category?: string }>();
    for (const s of active) {
      const name = keyOf(s).trim();
      if (!name) continue;
      const row = rows.get(name.toLowerCase()) ?? { name, category: s.serviceCategory, count: 0, completed: 0, reopens: 0 };
      row.count++;
      if (s.status === 'CLOSED') row.completed++;
      row.reopens += s.reopens;
      if (!row.lastAt || s.createdAt > row.lastAt) row.lastAt = s.createdAt;
      rows.set(name.toLowerCase(), row);
    }
    return [...rows.values()].sort((a, b) => b.count - a.count || (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0));
  };

  const months = new Map<string, number>();
  for (const s of active) months.set(monthKey(s.createdAt), (months.get(monthKey(s.createdAt)) ?? 0) + 1);

  // Every address they've used, newest first.
  const addresses = new Map<string, { address: string; city: string; state: string; pincode: string; lastUsedAt: Date; times: number }>();
  for (const r of registrations) {
    const k = `${r.address}|${r.pincode}`.toLowerCase();
    const row = addresses.get(k);
    if (row) row.times++;
    else addresses.set(k, { address: r.address, city: r.city, state: r.state, pincode: r.pincode, lastUsedAt: r.createdAt, times: 1 });
  }

  for (const job of jobs) {
    const { line1, line2, city, state, pinCode } = job.addressSnapshot;
    const address = [line1, line2].filter(Boolean).join(', ');
    const k = `${address}|${pinCode}`.toLowerCase();
    const row = addresses.get(k);
    if (row) {
      row.times++;
      if (job.createdAt > row.lastUsedAt) row.lastUsedAt = job.createdAt;
    } else addresses.set(k, { address, city, state, pincode: pinCode, lastUsedAt: job.createdAt, times: 1 });
  }

  const dates = [...active, ...liveBookings].map((s) => s.createdAt.getTime());
  const stats = {
    services: active.length + liveBookings.length,
    completed: active.filter((s) => s.status === 'CLOSED').length + liveBookings.filter((b) => b.statusGroup === 'COMPLETED').length,
    open: active.filter((s) => OPEN_STATUSES.includes(s.status)).length + liveBookings.filter((b) => b.statusGroup !== 'COMPLETED').length,
    cancelled: services.length - active.length + firstVisits.length - liveBookings.length,
    reopens: active.reduce((sum, s) => sum + s.reopens, 0) + bookings.length - firstVisits.length,
    reopenedServices: active.filter((s) => s.reopens > 0).length,
    callEnquiries: callEnquiries.length,
    websiteEnquiries: websiteEnquiries.length,
    firstServiceAt: dates.length ? new Date(Math.min(...dates)) : undefined,
    lastServiceAt: dates.length ? new Date(Math.max(...dates)) : undefined,
  };

  return {
    customer,
    kind: customerKind(stats.services),
    stats,
    byService: group((s) => s.serviceName),
    byCategory: group((s) => s.serviceCategory).map(({ name, count, completed, reopens, lastAt }) => ({ name, count, completed, reopens, lastAt })),
    byBrand: group((s) => s.brand).map(({ name, count, lastAt }) => ({ name, count, lastAt })),
    byMonth: [...months.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([month, count]) => ({ month, count })),
    addresses: [...addresses.values()].sort((a, b) => b.lastUsedAt.getTime() - a.lastUsedAt.getTime()),
    services,
    bookings,
    callEnquiries,
    websiteEnquiries,
  };
}

// All Customers → Delete: takes the profile off the list (and out of the
// search). Their service calls and enquiries are kept; a new call or
// enquiry from the same mobile brings the profile back.
export async function deleteCustomer(key: string, actor: ActorSnapshot) {
  const customer = await findCustomer(key);
  await CityCallsCustomerModel.updateOne({ _id: customer._id }, { $set: { deletedAt: new Date(), deletedBy: actor } });
}

// All Customer List → select → Delete: the same for many at once (by CityCalls ID).
export async function deleteCustomers(codes: string[], actor: ActorSnapshot) {
  const wanted = [...new Set(codes.map((c) => c.trim().toUpperCase()))];
  const result = await CityCallsCustomerModel.updateMany(
    { ...LIVE, customerCode: { $in: wanted } },
    { $set: { deletedAt: new Date(), deletedBy: actor } },
  );
  return { deleted: result.modifiedCount, notFound: wanted.length - result.modifiedCount };
}
