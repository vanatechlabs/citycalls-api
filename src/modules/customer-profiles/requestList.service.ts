import { Model, PipelineStage, Types } from 'mongoose';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { NotFoundError } from '../../lib/errors';
import { indiaDayRange } from '../../lib/indiaDate';
import { assertValidTransition } from '../../lib/statusEngine';
import { ServiceModel } from '../catalog/catalog.model';
import { MasterModel } from '../config/master.model';
import { CustomerModel } from '../customers/customers.model';
import { autoAssignTimes } from '../dispatch/dispatchQueue.service';
import { EmployeeModel } from '../employees/employees.model';
import { HappyCallModel } from '../follow-up/happyCalls.model';
import { ReopenRecordModel } from '../follow-up/reopenRecords.model';
import { BranchModel, SubBranchModel, TeamModel } from '../organization/organization.model';
import { IRegistration, REGISTRATION_TRANSITIONS, RegistrationModel } from '../registrations/registration.model';
import { HELP_NOW_SERVICE_CATEGORY, HIGLOW_SERVICE_CATEGORY } from '../registrations/registrations.service';
import { OFFICE_STATUS_ROLES, statusAfterMove } from '../service-requests/officeRules';
import { OfficeStep, officeStepsFrom } from '../service-requests/officeStatus.service';
import { AssigneeType, IServiceRequest, ServiceRequestModel, ServiceRequestStatus } from '../service-requests/serviceRequests.model';
import { businessCategoriesOfServices, businessCategoryOfMaster } from '../skills/businessCategory';
import { callCategory } from '../time-slots/slotAvailability';
import { UserModel } from '../users/users.model';
import { VendorModel } from '../vendors/vendors.model';
import { CancellationRequestModel } from './cancellationRequest.model';
import { CANCELLATION_DECIDERS, mayCancel } from './cancellationRequests.service';
import { CityCallsCustomerModel } from './customerProfile.model';
import { dateRangeFilter, parseSearch } from './customerProfile.service';
import { mobileKeysOf, normalizePhone } from './customerProfile.sync';
import { callScopeFilter, Filter, jobScopeFilter, mayChangeJob, mayWrite, oid, Viewer } from './requestAccess';
import { CallStage, callGroup, callStatusesIn, jobGroup, jobStatusesAtStage, jobStatusesIn, PAYMENT_DUE_STATUSES, RequestGroup, stageOfCall, stageOfJob } from './requestStatus';

// Customer workspace → Requests: website and phone calls not yet turned into a
// job, and every job, as one list. A call that became a job is that job's row,
// so nothing is listed twice.

export const REQUEST_SOURCES = ['WEBSITE', 'MOBILE_APP', 'CRM', 'REOPEN'] as const;
export type RequestSource = (typeof REQUEST_SOURCES)[number];

/** All Bookings → brand tabs. HiGlow and ClapPro are their own lines of business; everything else is CityCalls. */
export const REQUEST_BRANDS = ['CITY_CALLS', 'HIGLOW', 'HELP_NOW'] as const;
export type RequestBrand = (typeof REQUEST_BRANDS)[number];
const BRAND_CATEGORY = { HIGLOW: 'HIGLOW', HELP_NOW: 'CLAPPRO' } as const;
/** All Bookings → "Came from". Reopened jobs are only in All. */
const REQUEST_CHANNELS = ['WEBSITE', 'MOBILE_APP', 'CRM'] as const;

/** The quick filters above the list. */
export const REQUEST_VIEWS = ['UNASSIGNED', 'TODAY', 'IN_PROGRESS', 'COMPLETED', 'PAYMENT_DUE', 'CANCELLATION_REQUESTS', 'REOPEN_REQUESTS', 'HAPPY_CALLS_DUE'] as const;
export type RequestView = (typeof REQUEST_VIEWS)[number];

export interface RequestFilters {
  q?: string;
  source?: RequestSource;
  brand?: RequestBrand;
  status?: RequestGroup;
  /** New, Open, Pending, Part Pending, Reopen, Closed or Cancelled. */
  stage?: CallStage;
  assigned?: 'yes' | 'no';
  from?: string;
  to?: string;
  businessCategory?: string;
  view?: RequestView;
  /** One customer's requests: their CityCalls ID or mobile. */
  customer?: string;
}

export interface RequestListParams extends RequestFilters {
  page: number;
  limit: number;
}

// ── Filters ────────────────────────────────────────────────────────────────

// Given to somebody who does the work; a branch still has to pass it on.
const FIELD_ASSIGNEES: AssigneeType[] = ['TEAM', 'EMPLOYEE', 'VENDOR', 'OUTSOURCED_PARTNER'];
const NEEDS_NOBODY = [...jobStatusesIn('COMPLETED'), ...jobStatusesIn('CANCELLED')];
const NO_JOB = { serviceRequestId: { $exists: false } };

/** Matches jobs and calls the same filter means; null when it leaves none of that kind. */
interface Pair { jobs: Filter[] | null; calls: Filter[] | null }

const add = (pair: Pair, jobs: Filter | null, calls: Filter | null) => {
  pair.jobs = pair.jobs && jobs ? [...pair.jobs, jobs] : null;
  pair.calls = pair.calls && calls ? [...pair.calls, calls] : null;
};

function sourceFilter(source: RequestSource): [Filter | null, Filter | null] {
  switch (source) {
    case 'WEBSITE': return [{ source: 'WEBSITE' }, { source: 'WEBSITE' }];
    case 'MOBILE_APP': return [{ source: 'CUSTOMER_APP' }, null];
    case 'REOPEN': return [{ source: 'REOPEN' }, null];
    case 'CRM': return [{ source: { $nin: ['CUSTOMER_APP', 'WEBSITE', 'REOPEN'] } }, { source: 'ADMIN' }];
  }
}

function groupFilter(group: RequestGroup): [Filter, Filter] {
  // "Visit booked" with nobody to go is still waiting for a technician.
  const loose = { status: { $in: ['APPOINTMENT_SCHEDULED', 'RESCHEDULED'] }, assigneeType: { $nin: FIELD_ASSIGNEES } };
  const jobs: Filter = { status: { $in: jobStatusesIn(group) } };
  return [
    group === 'UNASSIGNED' ? { $or: [jobs, loose] } : group === 'ASSIGNED' ? { $and: [jobs, { $nor: [loose] }] } : jobs,
    { status: { $in: callStatusesIn(group) } },
  ];
}

function stageFilter(stage: CallStage): [Filter, Filter] {
  const calls: Filter = stage === 'PART_PENDING' ? { status: 'PENDING', partPending: true }
    : stage === 'PENDING' ? { status: 'PENDING', partPending: { $ne: true } }
    : { status: stage };
  return [
    { $or: [{ isReopen: true, status: { $in: jobStatusesAtStage(stage, true) } }, { isReopen: { $ne: true }, status: { $in: jobStatusesAtStage(stage, false) } }] },
    calls,
  ];
}

async function businessCategoryFilter(key: string): Promise<[Filter, Filter | null]> {
  const [categories, pairs] = await Promise.all([
    MasterModel.find({ masterType: 'SERVICE_CATEGORY' }).select('key label meta').lean(),
    // Calls only carry the website's own words, so the ones in use are read once and sorted into categories.
    RegistrationModel.aggregate<{ _id: string | null; names: string[] }>([{ $group: { _id: '$serviceCategory', names: { $addToSet: '$serviceName' } } }]),
  ]);
  const services = await ServiceModel.find({ categoryId: { $in: categories.filter((c) => businessCategoryOfMaster(c) === key).map((c) => c._id) } }).select('_id').lean();
  const calls = pairs.flatMap(({ _id, names }): Filter[] => {
    const matching = names.filter((serviceName) => callCategory({ serviceCategory: _id, serviceName }) === key);
    if (!matching.length) return [];
    return [{ serviceCategory: _id, ...(matching.length === names.length ? {} : { serviceName: { $in: matching } }) }];
  });
  return [{ serviceId: { $in: services.map((s) => s._id) } }, calls.length ? { $or: calls } : null];
}

async function brandFilter(brand: RequestBrand): Promise<[Filter, Filter | null]> {
  if (brand !== 'CITY_CALLS') return businessCategoryFilter(BRAND_CATEGORY[brand]);
  const [[higlowJobs, higlowCalls], [clapproJobs, clapproCalls]] = await Promise.all([businessCategoryFilter('HIGLOW'), businessCategoryFilter('CLAPPRO')]);
  const otherCalls = [higlowCalls, clapproCalls].filter((f): f is Filter => !!f);
  return [{ $nor: [higlowJobs, clapproJobs] }, otherCalls.length ? { $nor: otherCalls } : {}];
}

// Beyond this many matching customers the search text is too short to mean anybody.
const SEARCH_CUSTOMERS = 5000;

async function searchFilter(raw: string): Promise<[Filter, Filter]> {
  const { rx, phoneRx } = parseSearch(raw);
  const [customers, convertedCalls] = await Promise.all([
    CustomerModel.find({ $or: [{ name: rx }, ...(phoneRx ? [{ mobileKeys: phoneRx }, { 'contacts.mobile': phoneRx }] : [])] }).select('_id').limit(SEARCH_CUSTOMERS).lean(),
    // The number on the customer's first WhatsApp is the call's, also after it became a job.
    RegistrationModel.find({ serviceRequestId: { $exists: true }, $or: [{ registrationNo: rx }, { fullName: rx }] }).select('serviceRequestId').limit(SEARCH_CUSTOMERS).lean(),
  ]);
  return [
    {
      $or: [
        { number: rx }, { 'addressSnapshot.line1': rx }, { 'addressSnapshot.line2': rx }, { 'addressSnapshot.landmark': rx }, { 'addressSnapshot.city': rx }, { 'addressSnapshot.pinCode': rx },
        ...(customers.length ? [{ customerId: { $in: customers.map((c) => c._id) } }] : []),
        ...(convertedCalls.length ? [{ _id: { $in: convertedCalls.map((c) => c.serviceRequestId) } }] : []),
      ],
    },
    {
      $or: [
        { registrationNo: rx }, { fullName: rx }, { address: rx }, { city: rx }, { pincode: rx },
        ...(phoneRx ? [{ phone: phoneRx }, { altPhone: phoneRx }] : []),
      ],
    },
  ];
}

// Happy calls still to be made or repeated. `outcomeStatus` is the newer list;
// records from before it only have `status`.
const HAPPY_CALL_DUE = {
  $or: [
    { outcomeStatus: { $in: ['PENDING', 'SCHEDULED', 'ATTEMPTED', 'FOLLOW_UP_REQUIRED'] } },
    { outcomeStatus: { $exists: false }, status: { $in: ['PENDING', 'UNREACHABLE', 'RESCHEDULED'] } },
  ],
};

async function viewFilter(view: RequestView): Promise<[Filter, Filter | null]> {
  const jobsIn = async (model: Model<never>, filter: Filter, field: string): Promise<[Filter, null]> => {
    const rows = await model.find(filter as never).select(field).lean<Record<string, Types.ObjectId>[]>();
    return [{ _id: { $in: rows.map((row) => row[field]) } }, null];
  };
  switch (view) {
    case 'UNASSIGNED':
    case 'IN_PROGRESS':
    case 'COMPLETED': return groupFilter(view);
    case 'TODAY': {
      const { start, end } = indiaDayRange(new Date());
      const today = { $gte: start, $lt: end };
      return [{ scheduledDate: today, status: { $ne: 'CANCELLED' } }, { preferredDate: today, status: { $ne: 'CANCELLED' } }];
    }
    case 'PAYMENT_DUE': return [{ status: { $in: PAYMENT_DUE_STATUSES } }, null];
    case 'CANCELLATION_REQUESTS': return jobsIn(CancellationRequestModel as never, { status: 'PENDING' }, 'serviceRequestId');
    case 'REOPEN_REQUESTS': return jobsIn(ReopenRecordModel as never, { status: 'PENDING' }, 'requestedServiceRequestId');
    case 'HAPPY_CALLS_DUE': {
      const [due] = await jobsIn(HappyCallModel as never, HAPPY_CALL_DUE, 'serviceRequestId');
      return [{ $and: [due, { status: { $in: jobStatusesIn('COMPLETED') } }] }, null];
    }
  }
}

/** Phone and `customers` records behind a CityCalls ID or mobile; null when we know nobody by it. */
export async function resolveCustomerKey(key: string): Promise<{ phone: string; customerIds: Types.ObjectId[] } | null> {
  const phone = normalizePhone(key);
  const profile = await CityCallsCustomerModel.findOne(phone ? { phone } : { customerCode: key.trim().toUpperCase() }).select('phone customerIds').lean();
  if (profile) return { phone: profile.phone, customerIds: profile.customerIds ?? [] };
  return phone ? { phone, customerIds: [] } : null;
}

async function buildFilters(filters: RequestFilters, viewer: Viewer): Promise<Pair> {
  const [jobScope, callScope] = await Promise.all([jobScopeFilter(viewer), callScopeFilter(viewer)]);
  const pair: Pair = { jobs: jobScope && [jobScope], calls: callScope && [NO_JOB, callScope] };
  if (filters.source) add(pair, ...sourceFilter(filters.source));
  if (filters.brand) add(pair, ...await brandFilter(filters.brand));
  if (filters.status) add(pair, ...groupFilter(filters.status));
  if (filters.stage) add(pair, ...stageFilter(filters.stage));
  if (filters.assigned === 'yes') add(pair, { assigneeType: { $in: FIELD_ASSIGNEES } }, null);
  if (filters.assigned === 'no') {
    add(pair, { $or: [{ assigneeType: { $nin: FIELD_ASSIGNEES }, status: { $nin: NEEDS_NOBODY } }, { status: 'REASSIGNMENT_REQUIRED' }] }, { status: { $nin: ['CLOSED', 'CANCELLED'] } });
  }
  const createdAt = dateRangeFilter(filters.from, filters.to);
  if (createdAt) add(pair, { createdAt }, { createdAt });
  if (filters.businessCategory) add(pair, ...await businessCategoryFilter(filters.businessCategory));
  if (filters.customer) {
    const customer = await resolveCustomerKey(filters.customer);
    add(pair, customer?.customerIds.length ? { customerId: { $in: customer.customerIds } } : null, customer ? { phone: customer.phone } : null);
  }
  if (filters.q?.trim()) add(pair, ...await searchFilter(filters.q));
  if (filters.view) add(pair, ...await viewFilter(filters.view));
  return pair;
}

const all = (parts: Filter[]): Filter => {
  const real = parts.filter((part) => Object.keys(part).length);
  return real.length ? { $and: real } : {};
};

// ── Rows ───────────────────────────────────────────────────────────────────

export type RequestAction =
  | 'ASSIGN' | 'REASSIGN' | 'TRACK' | 'CONVERT' | 'CHANGE_STATUS' | 'MOVE_CALL' | 'RESCHEDULE' | 'CANCEL' | 'REQUEST_CANCELLATION' | 'DECIDE_CANCELLATION'
  | 'REOPEN' | 'DECIDE_REOPEN' | 'HAPPY_CALL' | 'NOTE' | 'CONTACT';

export interface RequestRow {
  key: string;
  kind: 'registration' | 'job';
  id: string;
  number: string;
  /** The website / phone call this job was made from. */
  call?: { id: string; number: string };
  source: RequestSource;
  sourceLabel: string;
  customer: { code?: string; name: string; phone: string; customerId?: string };
  service: string;
  businessCategory: string | null;
  address: { text: string; city: string; pinCode: string };
  scheduled: { date?: Date; slot?: string; toConfirm?: boolean };
  status: string;
  partPending?: boolean;
  statusGroup: RequestGroup;
  /** The status in a call's words (All Bookings → Status). */
  stage: CallStage;
  branch?: { id: string; name: string };
  assignee: { type: AssigneeType; id: string; name: string; phone?: string; technician?: { userId: string; name: string; phone?: string } } | null;
  autoAssignAt: Date | null;
  happyCall: { id: string; status: string; rating?: number; remarks?: string; nextFollowUpDate?: Date } | null;
  cancellationRequest: { id: string; reason: string; requestedAt: Date; requestedBy?: string } | null;
  reopenRequest: { id: string; reason: string; requestedAt: Date } | null;
  quitRequest: { reason: string; at: Date } | null;
  payment?: { mode: string; status: string; amount: number };
  reopenCount: number;
  createdAt: Date;
  /** What the office can mark for the technician right now. */
  officeSteps?: OfficeStep[];
  actions: RequestAction[];
}

type JobDoc = IServiceRequest & { _id: Types.ObjectId };
type CallDoc = IRegistration & { _id: Types.ObjectId };

const JOB_FIELDS = 'number customerId addressSnapshot serviceId branchId subBranchId assigneeType assigneeId vendorTechnicianUserId status source registrationId scheduledDate scheduledSlot isReopen originalServiceRequestId quitRequest prepayment bookingPrice createdAt';
const CALL_FIELDS = 'registrationNo source fullName phone address city pincode serviceName serviceCategory preferredDate timeSlot timeToConfirm status partPending statusHistory payment createdAt';

const byId = <T extends { _id: unknown }>(rows: T[]) => new Map(rows.map((row) => [String(row._id), row]));
const idsOf = (values: unknown[]) => [...new Set(values.filter(Boolean).map(String))];

type Person = { _id: unknown; name: string; mobile: string };

/** Names and phones of whoever these jobs are given to, one query per kind. */
async function assigneesOf(jobs: JobDoc[]): Promise<Map<string, RequestRow['assignee']>> {
  const ids = (type: AssigneeType) => idsOf(jobs.filter((j) => j.assigneeType === type).map((j) => j.assigneeId));
  const [employees, vendors, teams, branches, subBranches, technicians] = await Promise.all([
    EmployeeModel.find({ _id: { $in: ids('EMPLOYEE') } }).select('userId').populate<{ userId: Person | null }>('userId', 'name mobile').lean(),
    VendorModel.find({ _id: { $in: ids('VENDOR') } }).select('companyName contactPersons').lean(),
    TeamModel.find({ _id: { $in: ids('TEAM') } }).select('name').lean(),
    BranchModel.find({ _id: { $in: ids('BRANCH') } }).select('name').lean(),
    SubBranchModel.find({ _id: { $in: ids('SUB_BRANCH') } }).select('name').lean(),
    UserModel.find({ _id: { $in: idsOf(jobs.map((j) => j.vendorTechnicianUserId)) } }).select('name mobile').lean<Person[]>(),
  ]);
  const people = byId(employees);
  const companies = byId(vendors);
  const names: Partial<Record<AssigneeType, Map<string, { name: string }>>> = { TEAM: byId(teams), BRANCH: byId(branches), SUB_BRANCH: byId(subBranches) };
  const partnerStaff = byId(technicians);

  return new Map(jobs.map((job) => {
    if (!job.assigneeType || !job.assigneeId) return [String(job._id), null];
    const id = String(job.assigneeId);
    const base = { type: job.assigneeType, id };
    if (job.assigneeType === 'EMPLOYEE') {
      const user = people.get(id)?.userId;
      return [String(job._id), {
        ...base, name: user?.name ?? 'Former employee', phone: user?.mobile,
        ...(user ? { technician: { userId: String(user._id), name: user.name, phone: user.mobile } } : {}),
      }];
    }
    if (job.assigneeType === 'VENDOR') {
      const company = companies.get(id);
      const technician = job.vendorTechnicianUserId ? partnerStaff.get(String(job.vendorTechnicianUserId)) : undefined;
      return [String(job._id), {
        ...base, name: company?.companyName ?? 'Former partner', phone: company?.contactPersons?.[0]?.mobile,
        ...(technician ? { technician: { userId: String(technician._id), name: technician.name, phone: technician.mobile } } : {}),
      }];
    }
    return [String(job._id), { ...base, name: names[job.assigneeType]?.get(id)?.name ?? 'Outside partner' }];
  }));
}

const canMove = (from: string, to: string, viewer: Viewer) => {
  try {
    assertValidTransition('SERVICE_REQUEST', from, to, viewer.user.role);
    return true;
  } catch {
    return false;
  }
};

const canMoveVisit = (status: ServiceRequestStatus, viewer: Viewer) => {
  try {
    statusAfterMove(status, viewer.user.role);
    return true;
  } catch {
    return false;
  }
};

// Worked out from the same rules the endpoints check; they check again.
function jobActions(job: JobDoc, row: Omit<RequestRow, 'actions'>, viewer: Viewer): RequestAction[] {
  const jobPath = `/service-requests/${row.id}`;
  const edit = mayWrite(viewer, 'serviceRequests', 'edit', jobPath) && mayChangeJob(job, viewer);
  const assign = mayWrite(viewer, 'serviceRequests', 'assign', jobPath);
  const open = row.statusGroup !== 'COMPLETED' && row.statusGroup !== 'CANCELLED';
  const given = !!row.assignee && FIELD_ASSIGNEES.includes(row.assignee.type) && job.status !== 'REASSIGNMENT_REQUIRED';
  const actions: RequestAction[] = [];
  if (assign && open) actions.push(given ? 'REASSIGN' : 'ASSIGN');
  if (open && given) actions.push('TRACK');
  if (edit && row.officeSteps?.length && OFFICE_STATUS_ROLES.includes(viewer.user.role)) actions.push('CHANGE_STATUS');
  if (edit && open && canMoveVisit(job.status, viewer)) actions.push('RESCHEDULE');
  if (row.cancellationRequest) {
    if (edit && CANCELLATION_DECIDERS.includes(viewer.user.role)) actions.push('DECIDE_CANCELLATION');
  } else if (edit && mayCancel(job.status, viewer.user.role)) actions.push('CANCEL');
  else if (edit && open) actions.push('REQUEST_CANCELLATION');
  if (row.reopenRequest) {
    if (mayWrite(viewer, 'happyCalls', 'edit', '/reopen-requests')) actions.push('DECIDE_REOPEN');
  } else if (edit && ['CLOSED', 'PAID'].includes(job.status) && canMove(job.status, 'REOPENED', viewer)) actions.push('REOPEN');
  if (row.happyCall && row.statusGroup === 'COMPLETED' && !['COMPLETED', 'SUCCESSFUL'].includes(row.happyCall.status) && mayWrite(viewer, 'happyCalls', 'edit', '/happy-calls')) actions.push('HAPPY_CALL');
  if (mayWrite(viewer, 'customers', 'edit', '/customer-profiles')) actions.push('NOTE');
  if (row.customer.phone) actions.push('CONTACT');
  return actions;
}

function callActions(call: CallDoc, row: Omit<RequestRow, 'actions'>, viewer: Viewer): RequestAction[] {
  const edit = mayWrite(viewer, 'customers', 'edit', '/customer-profiles');
  const open = row.statusGroup !== 'COMPLETED' && row.statusGroup !== 'CANCELLED';
  const actions: RequestAction[] = [];
  if (open && edit && mayWrite(viewer, 'serviceRequests', 'create', '/customer-profiles')) {
    // "Assign" on a call makes the job first and goes straight on to choosing a technician.
    if (mayWrite(viewer, 'serviceRequests', 'assign', '/service-requests')) actions.push('ASSIGN');
    actions.push('CONVERT');
  }
  if (mayWrite(viewer, 'customers', 'edit', '/registrations') && REGISTRATION_TRANSITIONS[call.status].length) actions.push('MOVE_CALL');
  if (edit) actions.push('NOTE');
  if (row.customer.phone) actions.push('CONTACT');
  return actions;
}

const SOURCE_LABELS: Record<RequestSource, string> = { WEBSITE: 'Website', MOBILE_APP: 'Mobile App', CRM: 'CRM', REOPEN: 'Reopened' };
const websiteName = (serviceCategory?: string) =>
  serviceCategory === HIGLOW_SERVICE_CATEGORY ? 'HiGlow website' : serviceCategory === HELP_NOW_SERVICE_CATEGORY ? 'ClapPro website' : 'Website';
const jobSource = (job: Pick<JobDoc, 'source'>): RequestSource =>
  job.source === 'CUSTOMER_APP' ? 'MOBILE_APP' : job.source === 'WEBSITE' ? 'WEBSITE' : job.source === 'REOPEN' ? 'REOPEN' : 'CRM';

async function jobRows(ids: Types.ObjectId[], viewer: Viewer): Promise<RequestRow[]> {
  if (!ids.length) return [];
  const jobs = await ServiceRequestModel.find({ _id: { $in: ids } }).select(JOB_FIELDS).lean<JobDoc[]>();
  const [customers, services, categories, branches, assignees, calls, happyCalls, cancellations, reopenRequests, reopens, autoTimes] = await Promise.all([
    CustomerModel.find({ _id: { $in: idsOf(jobs.map((j) => j.customerId)) } }).select('name contacts').lean(),
    ServiceModel.find({ _id: { $in: idsOf(jobs.map((j) => j.serviceId)) } }).select('name').lean(),
    businessCategoriesOfServices(jobs.map((j) => j.serviceId)),
    BranchModel.find({ _id: { $in: idsOf(jobs.map((j) => j.branchId)) } }).select('name').lean(),
    assigneesOf(jobs),
    RegistrationModel.find({ _id: { $in: idsOf(jobs.map((j) => j.registrationId)) } }).select('registrationNo serviceCategory').lean(),
    HappyCallModel.find({ serviceRequestId: { $in: ids } }).lean<HappyCallDoc[]>(),
    CancellationRequestModel.find({ serviceRequestId: { $in: ids }, status: 'PENDING' }).populate<{ requestedBy: { name?: string } | null }>('requestedBy', 'name').lean(),
    ReopenRecordModel.find({ requestedServiceRequestId: { $in: ids }, status: 'PENDING' }).select('requestedServiceRequestId reason reopenedAt').lean(),
    // Counted on the first visit, which is what every repeat visit points back to.
    ReopenRecordModel.find({ status: 'APPROVED', $or: [{ originalServiceRequestId: { $in: ids } }, { newServiceRequestId: { $in: ids } }] }).select('originalServiceRequestId newServiceRequestId reopenCount').lean(),
    autoAssignTimes(ids.map(String)),
  ]);
  const [customerOf, serviceOf, branchOf, callOf] = [byId(customers), byId(services), byId(branches), byId(calls)];
  const phoneOf = (job: JobDoc) => {
    const contacts = customerOf.get(String(job.customerId))?.contacts;
    return mobileKeysOf(contacts)[0] ?? contacts?.[0]?.mobile ?? '';
  };
  const profiles = await CityCallsCustomerModel.find({ phone: { $in: idsOf(jobs.map(phoneOf)) } }).select('phone customerCode').lean();
  const codeOf = new Map(profiles.map((p) => [p.phone, p.customerCode]));

  return jobs.map((job) => {
    const id = String(job._id);
    const customer = customerOf.get(String(job.customerId));
    const call = job.registrationId ? callOf.get(String(job.registrationId)) : undefined;
    const happy = happyCalls.find((h) => String(h.serviceRequestId) === id);
    const cancellation = cancellations.find((c) => String(c.serviceRequestId) === id);
    const reopen = reopenRequests.find((r) => String(r.requestedServiceRequestId) === id);
    const source = jobSource(job);
    const assignee = assignees.get(id) ?? null;
    const loose = jobGroup(job.status) === 'ASSIGNED' && !(assignee && FIELD_ASSIGNEES.includes(assignee.type));
    const address = job.addressSnapshot;
    const branch = job.branchId ? branchOf.get(String(job.branchId)) : undefined;
    const row: Omit<RequestRow, 'actions'> = {
      key: `job:${id}`,
      kind: 'job',
      id,
      number: job.number,
      ...(call ? { call: { id: String(call._id), number: call.registrationNo } } : {}),
      source,
      sourceLabel: source === 'WEBSITE' ? websiteName(call?.serviceCategory) : SOURCE_LABELS[source],
      customer: { code: codeOf.get(phoneOf(job)), name: customer?.name ?? 'Customer', phone: phoneOf(job), customerId: String(job.customerId) },
      service: serviceOf.get(String(job.serviceId))?.name ?? 'Service',
      businessCategory: categories.get(String(job.serviceId)) ?? null,
      address: { text: [address.line1, address.line2, address.landmark].filter(Boolean).join(', '), city: address.city, pinCode: address.pinCode },
      scheduled: { date: job.scheduledDate, slot: job.scheduledSlot },
      status: job.status,
      statusGroup: loose ? 'UNASSIGNED' : jobGroup(job.status),
      stage: stageOfJob(job),
      ...(branch ? { branch: { id: String(branch._id), name: branch.name } } : {}),
      assignee,
      autoAssignAt: autoTimes.get(id) ?? null,
      happyCall: happy ? { id: String(happy._id), status: happy.outcomeStatus ?? happy.status, rating: happy.customerSatisfaction, remarks: happy.remarks, nextFollowUpDate: happy.nextFollowUpDate } : null,
      cancellationRequest: cancellation ? { id: String(cancellation._id), reason: cancellation.reason, requestedAt: cancellation.requestedAt, requestedBy: cancellation.requestedBy?.name } : null,
      reopenRequest: reopen ? { id: String(reopen._id), reason: reopen.reason, requestedAt: reopen.reopenedAt } : null,
      quitRequest: job.quitRequest?.at ? { reason: job.quitRequest.reason, at: job.quitRequest.at } : null,
      ...(job.prepayment ? { payment: { mode: 'ONLINE', status: 'PAID', amount: job.prepayment.amount } } : {}),
      reopenCount: Math.max(0, ...reopens.filter((r) => String(r.originalServiceRequestId) === id || String(r.newServiceRequestId) === id).map((r) => r.reopenCount)),
      createdAt: job.createdAt,
      officeSteps: officeStepsFrom(job),
    };
    return { ...row, actions: jobActions(job, row, viewer) };
  });
}

type HappyCallDoc = { _id: unknown; serviceRequestId: unknown; status: string; outcomeStatus?: string; customerSatisfaction?: number; remarks?: string; nextFollowUpDate?: Date };

async function callRows(ids: Types.ObjectId[], viewer: Viewer): Promise<RequestRow[]> {
  if (!ids.length) return [];
  const calls = await RegistrationModel.find({ _id: { $in: ids } }).select(CALL_FIELDS).lean<CallDoc[]>();
  const profiles = await CityCallsCustomerModel.find({ phone: { $in: idsOf(calls.map((c) => normalizePhone(c.phone))) } }).select('phone customerCode').lean();
  const codeOf = new Map(profiles.map((p) => [p.phone, p.customerCode]));
  return calls.map((call) => {
    const id = String(call._id);
    const source: RequestSource = call.source === 'WEBSITE' ? 'WEBSITE' : 'CRM';
    const phone = normalizePhone(call.phone) || call.phone;
    const row: Omit<RequestRow, 'actions'> = {
      key: `registration:${id}`,
      kind: 'registration',
      id,
      number: call.registrationNo,
      source,
      sourceLabel: source === 'WEBSITE' ? websiteName(call.serviceCategory) : 'CRM',
      customer: { code: codeOf.get(phone), name: call.fullName, phone },
      service: call.serviceName,
      businessCategory: callCategory(call),
      address: { text: call.address, city: call.city, pinCode: call.pincode },
      scheduled: { date: call.preferredDate, slot: call.timeSlot, ...(call.timeToConfirm ? { toConfirm: true } : {}) },
      status: call.status,
      ...(call.partPending ? { partPending: true } : {}),
      statusGroup: callGroup(call.status),
      stage: stageOfCall(call),
      assignee: null,
      autoAssignAt: null,
      happyCall: null,
      cancellationRequest: null,
      reopenRequest: null,
      quitRequest: null,
      ...(call.payment ? { payment: { mode: call.payment.mode, status: call.payment.status, amount: call.payment.amount } } : {}),
      reopenCount: (call.statusHistory ?? []).filter((h) => h.to === 'REOPENED').length,
      createdAt: call.createdAt,
    };
    return { ...row, actions: callActions(call, row, viewer) };
  });
}

type KeyRow = { _id: Types.ObjectId; kind: 'job' | 'registration' };

async function rowsFor(keys: KeyRow[], viewer: Viewer): Promise<RequestRow[]> {
  const [jobs, calls] = await Promise.all([
    jobRows(keys.filter((k) => k.kind === 'job').map((k) => k._id), viewer),
    callRows(keys.filter((k) => k.kind === 'registration').map((k) => k._id), viewer),
  ]);
  const rows = new Map([...jobs, ...calls].map((row) => [row.key, row]));
  return keys.map((k) => rows.get(`${k.kind}:${k._id}`)).filter((row): row is RequestRow => !!row);
}

// ── Reading ────────────────────────────────────────────────────────────────

const NEWEST = { createdAt: -1, _id: -1 } as const;

export async function listRequests(params: RequestListParams, viewer: Viewer) {
  const { page, limit } = params;
  const { jobs, calls } = await buildFilters(params, viewer);
  const upTo = page * limit;
  // Each side reads no further than this page needs, straight off its
  // createdAt index; only those few are then put in one order.
  const side = (parts: Filter[], kind: KeyRow['kind']): PipelineStage[] => [
    { $match: all(parts) }, { $sort: NEWEST }, { $limit: upTo }, { $project: { createdAt: 1, kind: { $literal: kind } } },
  ];
  const window: PipelineStage[] = [{ $sort: NEWEST }, { $skip: upTo - limit }, { $limit: limit }];
  const keys = jobs
    ? ServiceRequestModel.aggregate<KeyRow>([
      ...side(jobs, 'job'),
      ...(calls ? [{ $unionWith: { coll: RegistrationModel.collection.name, pipeline: side(calls, 'registration') as never } }] : []),
      ...window,
    ])
    : calls ? RegistrationModel.aggregate<KeyRow>([...side(calls, 'registration'), ...window]) : Promise.resolve([]);
  const [page_, jobCount, callCount] = await Promise.all([
    keys,
    jobs ? ServiceRequestModel.countDocuments(all(jobs)) : 0,
    calls ? RegistrationModel.countDocuments(all(calls)) : 0,
  ]);
  return { items: await rowsFor(page_, viewer), meta: buildPaginationMeta(page, limit, jobCount + callCount) };
}

/** How many requests each quick filter would show, with the other filters as they are. */
export async function countRequestViews(filters: RequestFilters, viewer: Viewer): Promise<Record<RequestView | 'ALL', number>> {
  const base = await buildFilters({ ...filters, view: undefined }, viewer);
  const count = async (view?: RequestView) => {
    const pair: Pair = { ...base };
    if (view) add(pair, ...await viewFilter(view));
    const [jobs, calls] = await Promise.all([
      pair.jobs ? ServiceRequestModel.countDocuments(all(pair.jobs)) : 0,
      pair.calls ? RegistrationModel.countDocuments(all(pair.calls)) : 0,
    ]);
    return jobs + calls;
  };
  const counts = await Promise.all([undefined, ...REQUEST_VIEWS].map(count));
  return Object.fromEntries(['ALL', ...REQUEST_VIEWS].map((name, i) => [name, counts[i]])) as Record<RequestView | 'ALL', number>;
}

async function countPair({ jobs, calls }: Pair): Promise<number> {
  const [jobCount, callCount] = await Promise.all([
    jobs ? ServiceRequestModel.countDocuments(all(jobs)) : 0,
    calls ? RegistrationModel.countDocuments(all(calls)) : 0,
  ]);
  return jobCount + callCount;
}

/**
 * Numbers on All Bookings' brand tabs and "Came from" pills. Each set is
 * counted with the other one as chosen, so the numbers add up to what is shown.
 */
export async function countRequestOrigins(filters: RequestFilters, viewer: Viewer) {
  const total = async (f: RequestFilters) => countPair(await buildFilters(f, viewer));
  const anyBrand = { ...filters, brand: undefined, view: undefined };
  const anySource = { ...filters, source: undefined, view: undefined };
  const [brandAll, ...brands] = await Promise.all([total(anyBrand), ...REQUEST_BRANDS.map((brand) => total({ ...anyBrand, brand }))]);
  const [channelAll, ...channels] = await Promise.all([total(anySource), ...REQUEST_CHANNELS.map((source) => total({ ...anySource, source }))]);
  return {
    brands: { ALL: brandAll, ...Object.fromEntries(REQUEST_BRANDS.map((b, i) => [b, brands[i]])) } as Record<RequestBrand | 'ALL', number>,
    channels: { ALL: channelAll, ...Object.fromEntries(REQUEST_CHANNELS.map((c, i) => [c, channels[i]])) } as Record<(typeof REQUEST_CHANNELS)[number] | 'ALL', number>,
  };
}

/** One row again after something was done to it. The key of a call that became a job gives the job. */
export async function getRequestRow(key: string, viewer: Viewer): Promise<RequestRow> {
  const [, kind, id] = /^(job|registration):([a-f0-9]{24})$/i.exec(key) ?? [];
  if (!id) throw new NotFoundError('Request not found');
  const [jobScope, callScope] = await Promise.all([jobScopeFilter(viewer), callScopeFilter(viewer)]);
  let jobId: Types.ObjectId | undefined = kind === 'job' ? oid(id) : undefined;
  if (kind === 'registration') {
    const call = callScope && await RegistrationModel.findOne(all([{ _id: oid(id) }, callScope])).select('serviceRequestId').lean();
    if (call && !call.serviceRequestId) return (await callRows([oid(id)], viewer))[0];
    jobId = call?.serviceRequestId ?? (await ServiceRequestModel.findOne({ registrationId: id }).select('_id').lean())?._id as Types.ObjectId | undefined;
  }
  const seen = jobId && jobScope && await ServiceRequestModel.exists(all([{ _id: jobId }, jobScope]));
  if (!seen) throw new NotFoundError('Request not found');
  return (await jobRows([jobId!], viewer))[0];
}

/** The newest request of each customer on a page, as far as this person may see it. */
export async function latestRequestRows(customers: { latestJob?: { _id: unknown } | null; latestCall?: { _id: unknown } | null }[], viewer: Viewer): Promise<(RequestRow | null)[]> {
  const [jobScope, callScope] = await Promise.all([jobScopeFilter(viewer), callScopeFilter(viewer)]);
  const jobIds = customers.flatMap((c) => (c.latestJob ? [oid(String(c.latestJob._id))] : []));
  const callIds = customers.flatMap((c) => (!c.latestJob && c.latestCall ? [oid(String(c.latestCall._id))] : []));
  const [jobs, calls] = await Promise.all([
    jobScope && jobIds.length ? ServiceRequestModel.find(all([{ _id: { $in: jobIds } }, jobScope])).select('_id').lean() : [],
    // A call that became a job is worked on as that job.
    callScope && callIds.length ? RegistrationModel.find(all([{ _id: { $in: callIds } }, NO_JOB, callScope])).select('_id').lean() : [],
  ]);
  const rows = new Map([...await jobRows(jobs.map((j) => j._id as Types.ObjectId), viewer), ...await callRows(calls.map((c) => c._id as Types.ObjectId), viewer)].map((row) => [row.id, row]));
  return customers.map((c) => rows.get(String((c.latestJob ?? c.latestCall)?._id)) ?? null);
}

/** Throws unless this person may see the call; used before anything is done to it. */
export async function assertCallVisible(registrationId: string, viewer: Viewer): Promise<void> {
  const scope = await callScopeFilter(viewer);
  const visible = scope && Types.ObjectId.isValid(registrationId) && await RegistrationModel.exists(all([{ _id: oid(registrationId) }, scope]));
  if (!visible) throw new NotFoundError('Call not found');
}

