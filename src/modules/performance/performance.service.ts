import { FilterQuery, Types } from 'mongoose';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { ForbiddenError, NotFoundError } from '../../lib/errors';
import { indiaDayRange } from '../../lib/indiaDate';
import { AccessTokenPayload } from '../../lib/jwt';
import { isFieldRole } from '../../lib/ownFieldScope';
import { ServiceModel } from '../catalog/catalog.model';
import { CustomerModel } from '../customers/customers.model';
import { EmployeeModel, IEmployee } from '../employees/employees.model';
import { HappyCallModel } from '../follow-up/happyCalls.model';
import { BranchModel, TeamModel } from '../organization/organization.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { businessCategoriesOfServices, listBusinessCategories } from '../skills/businessCategory';
import { DataScope } from '../users/users.types';
import { UserModel } from '../users/users.model';
import { IVendor, VendorModel, VendorTechnicianModel } from '../vendors/vendors.model';
import { Average, JobFilter, MIN_JOBS_FOR_RATES, NUMBER_MEANINGS, PARTNER_KINDS, PartnerKind, PartnerNumbers, partnerNumbers } from './partnerNumbers';

// Lists of people with the numbers from partnerNumbers.ts beside them. Nothing
// is calculated here.

export interface Period { from?: Date; to?: Date }

export interface PerformanceQuery extends Period {
  businessCategory?: string;
  branchId?: string;
  teamId?: string;
  partnerType?: PartnerKind;
  vendorId?: string;
  q?: string;
  sort?: SortKey;
  dir?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

/** Whole days in India; the last one counts to its end. Without dates: everything. */
const periodOf = ({ from, to }: Period): Pick<JobFilter, 'from' | 'to'> => ({
  ...(from ? { from: indiaDayRange(from).start } : {}),
  ...(to ? { to: indiaDayRange(to).end } : {}),
});

async function servicesIn(businessCategory: string): Promise<string[]> {
  const ids = (await ServiceModel.find().distinct('_id')).map(String);
  const categories = await businessCategoriesOfServices(ids);
  return ids.filter((id) => categories.get(id) === businessCategory);
}

/** The jobs that count, within what this user may see. */
async function jobFilter(query: Period & Pick<PerformanceQuery, 'businessCategory' | 'branchId'>, scope: DataScope, user: AccessTokenPayload): Promise<JobFilter> {
  const branchId = scope === 'ALL' ? query.branchId : user.branchId;
  if (scope !== 'ALL' && !branchId) throw new ForbiddenError('Your account belongs to no branch');
  return { ...periodOf(query), branchId, ...(query.businessCategory ? { serviceIds: await servicesIn(query.businessCategory) } : {}) };
}

/** Partner companies serve every branch, so a sub-branch or team manager sees only their own staff. */
const staffOnly = (scope: DataScope) => scope === 'SUB_BRANCH' || scope === 'TEAM';

function employeeScope(scope: DataScope, user: AccessTokenPayload): FilterQuery<IEmployee> {
  if (scope === 'ALL') return {};
  if (scope === 'SUB_BRANCH') return { branchId: user.branchId, subBranchId: user.subBranchId ?? null };
  if (scope === 'TEAM') return { branchId: user.branchId, teamId: user.teamId ?? null };
  return { branchId: user.branchId };
}

export interface PartnerRow {
  kind: PartnerKind;
  /** Employee, company, or (for a partner's technician) user id. */
  id: string;
  name: string;
  mobile: string | null;
  active: boolean;
  vendorId: string | null;
  vendorName: string | null;
  branchId: string | null;
  branchName: string | null;
  teamName: string | null;
  businessCategories: string[];
}

interface PeopleQuery extends Pick<PerformanceQuery, 'teamId' | 'partnerType' | 'vendorId'> {
  branchId?: string;
  only?: { kind: PartnerKind; id: string };
}

async function readPeople(query: PeopleQuery, scope: DataScope, user: AccessTokenPayload): Promise<PartnerRow[]> {
  const { only } = query;
  const wants = (kind: PartnerKind) => (only ? only.kind === kind : !query.partnerType || query.partnerType === kind);
  const partners = !staffOnly(scope);
  const team = query.teamId ? await TeamModel.findById(query.teamId).select('memberIds vendorIds').lean() : null;
  const vendorIds = query.vendorId ? [query.vendorId] : query.teamId ? (team?.vendorIds ?? []).map(String) : null;

  const vendorFilter: FilterQuery<IVendor> = only?.kind === 'VENDOR' ? { _id: only.id } : vendorIds ? { _id: { $in: vendorIds } } : {};
  const [employees, vendors, technicians] = await Promise.all([
    wants('EMPLOYEE') && !query.vendorId
      ? EmployeeModel.find({
        $and: [
          employeeScope(scope, user), query.branchId ? { branchId: query.branchId } : {}, only ? { _id: only.id } : {},
          query.teamId ? { $or: [{ teamId: query.teamId }, { userId: { $in: team?.memberIds ?? [] } }] } : {},
        ],
      }).select('userId branchId teamId active partnerProfile.businessCategories').lean()
      : [],
    partners && (wants('VENDOR') || wants('VENDOR_TECHNICIAN')) ? VendorModel.find(only?.kind === 'VENDOR_TECHNICIAN' ? {} : vendorFilter).select('companyName active blacklisted partnerProfile.businessCategories').lean() : [],
    partners && wants('VENDOR_TECHNICIAN') ? VendorTechnicianModel.find(only ? { userId: only.id } : vendorIds ? { vendorId: { $in: vendorIds } } : {}).select('userId vendorId active partnerProfile.businessCategories').lean() : [],
  ]);
  const [users, branches, teams, labels] = await Promise.all([
    UserModel.find({ $or: [{ _id: { $in: [...employees.map((e) => e.userId), ...technicians.map((t) => t.userId)] } }, { vendorId: { $in: vendors.map((v) => v._id) }, role: 'VENDOR_OWNER' }] }).select('name mobile vendorId role').lean(),
    BranchModel.find({ _id: { $in: employees.map((e) => e.branchId) } }).select('name').lean(),
    TeamModel.find({ _id: { $in: employees.map((e) => e.teamId).filter(Boolean) } }).select('name').lean(),
    listBusinessCategories(),
  ]);
  const byId = <T extends { _id: unknown }>(rows: T[]) => new Map(rows.map((r) => [String(r._id), r]));
  const [userOf, branchOf, teamOf, vendorOf] = [byId(users), byId(branches), byId(teams), byId(vendors)];
  const ownerOf = new Map(users.filter((u) => u.role === 'VENDOR_OWNER').map((u) => [String(u.vendorId), u]));
  const labelOf = new Map(labels.map((l) => [l.key, l.label]));
  const work = (keys?: string[]) => (keys ?? []).map((key) => labelOf.get(key) ?? key);

  return [
    ...employees.map((e): PartnerRow => ({
      kind: 'EMPLOYEE', id: String(e._id), name: userOf.get(String(e.userId))?.name ?? 'Employee', mobile: userOf.get(String(e.userId))?.mobile ?? null, active: e.active !== false,
      vendorId: null, vendorName: null, branchId: String(e.branchId), branchName: branchOf.get(String(e.branchId))?.name ?? null, teamName: teamOf.get(String(e.teamId))?.name ?? null,
      businessCategories: work(e.partnerProfile?.businessCategories),
    })),
    ...(wants('VENDOR') ? vendors : []).map((v): PartnerRow => ({
      kind: 'VENDOR', id: String(v._id), name: v.companyName, mobile: ownerOf.get(String(v._id))?.mobile ?? null, active: v.active !== false && !v.blacklisted,
      vendorId: String(v._id), vendorName: v.companyName, branchId: null, branchName: null, teamName: null, businessCategories: work(v.partnerProfile?.businessCategories),
    })),
    ...technicians.filter((t) => vendorOf.has(String(t.vendorId))).map((t): PartnerRow => ({
      kind: 'VENDOR_TECHNICIAN', id: String(t.userId), name: userOf.get(String(t.userId))?.name ?? 'Technician', mobile: userOf.get(String(t.userId))?.mobile ?? null, active: t.active !== false,
      vendorId: String(t.vendorId), vendorName: vendorOf.get(String(t.vendorId))!.companyName, branchId: null, branchName: null, teamName: null, businessCategories: work(t.partnerProfile?.businessCategories),
    })),
  ];
}

export interface PartnerPerformance extends PartnerRow { numbers: PartnerNumbers }

async function addNumbers(rows: PartnerRow[], filter: JobFilter): Promise<PartnerPerformance[]> {
  const byKind = new Map(await Promise.all(PARTNER_KINDS.map(async (kind) => [kind, await partnerNumbers(kind, rows.filter((r) => r.kind === kind).map((r) => r.id), filter)] as const)));
  return rows.map((row) => ({ ...row, numbers: byKind.get(row.kind)!.get(row.id)! }));
}

const hadWork = (n: PartnerNumbers) => n.assigned + n.completed + n.openJobs + n.accepted + n.rejected + n.missed > 0;

// ── Sorting ─────────────────────────────────────────────────────────────────

export const SORT_KEYS = ['name', 'assigned', 'accepted', 'rejected', 'missed', 'completed', 'cancelled', 'reassigned', 'reopened', 'openJobs', 'acceptanceRate', 'completionRate', 'reopenRate', 'firstTimeRate', 'onTimeRate', 'rating', 'responseMinutes', 'travelMinutes', 'workMinutes', 'lastJobAt'] as const;
export type SortKey = (typeof SORT_KEYS)[number];

function sortValue(row: PartnerPerformance, key: Exclude<SortKey, 'name'>): number | null {
  const value: number | Date | Average | null = row.numbers[key];
  if (value === null || typeof value === 'number') return value;
  return value instanceof Date ? value.getTime() : value.average;
}

function sortRows(rows: PartnerPerformance[], key: SortKey, dir: 'asc' | 'desc') {
  const way = dir === 'asc' ? 1 : -1;
  return rows.sort((a, b) => {
    if (key === 'name') return way * a.name.localeCompare(b.name);
    const [x, y] = [sortValue(a, key), sortValue(b, key)];
    // Unknown is neither best nor worst: always last.
    if (x === null || y === null) return Number(x === null) - Number(y === null) || a.name.localeCompare(b.name);
    return way * (x - y) || a.name.localeCompare(b.name);
  });
}

// ── What the screens ask for ────────────────────────────────────────────────

const explained = { definitions: NUMBER_MEANINGS, minJobsForRates: MIN_JOBS_FOR_RATES };

/** Everyone in the user's reach who is active or had work in the period, with their numbers. */
export async function listPartnerPerformance(query: PerformanceQuery, scope: DataScope, user: AccessTokenPayload) {
  if (isFieldRole(user.role)) throw new ForbiddenError('Only office staff can compare partners');
  const filter = await jobFilter(query, scope, user);
  const people = await readPeople({ ...query, branchId: filter.branchId }, scope, user);
  const text = query.q?.trim().toLowerCase();
  const found = text ? people.filter((p) => [p.name, p.mobile, p.vendorName].some((value) => value?.toLowerCase().includes(text))) : people;
  // With a branch or a kind of work chosen, a company without any such job is only noise.
  const label = query.businessCategory ? (await listBusinessCategories()).find((c) => c.key === query.businessCategory)?.label ?? query.businessCategory : null;
  const belongs = (p: PartnerPerformance) => p.active && (!label || p.businessCategories.includes(label)) && (p.kind === 'EMPLOYEE' || !filter.branchId);
  const rows = (await addNumbers(found, filter)).filter((p) => hadWork(p.numbers) || belongs(p));
  sortRows(rows, query.sort ?? 'completed', query.dir ?? 'desc');
  const page = query.page ?? 1;
  const limit = query.limit ?? 25;
  return { data: { items: rows.slice((page - 1) * limit, page * limit), ...explained }, meta: buildPaginationMeta(page, limit, rows.length) };
}

const LATEST_JOBS = 15;

async function latestJobs(row: PartnerRow, filter: JobFilter) {
  const jobs = await ServiceRequestModel.find({
    ...(row.kind === 'VENDOR_TECHNICIAN' ? { vendorTechnicianUserId: row.id } : { assigneeType: row.kind, assigneeId: row.id }),
    ...(filter.branchId ? { branchId: filter.branchId } : {}), ...(filter.serviceIds ? { serviceId: { $in: filter.serviceIds } } : {}),
  }).select('number status serviceId customerId scheduledDate scheduledSlot slotEndAt arrivedAt completedAt isReopen createdAt').sort({ createdAt: -1 }).limit(LATEST_JOBS).lean();
  const [services, customers, calls] = await Promise.all([
    ServiceModel.find({ _id: { $in: jobs.map((j) => j.serviceId) } }).select('name').lean(),
    CustomerModel.find({ _id: { $in: jobs.map((j) => j.customerId) } }).select('name').lean(),
    HappyCallModel.find({ serviceRequestId: { $in: jobs.map((j) => j._id) } }).select('serviceRequestId customerSatisfaction').lean(),
  ]);
  const nameOf = new Map([...services, ...customers].map((x) => [String(x._id), x.name]));
  const ratingOf = new Map(calls.map((c) => [String(c.serviceRequestId), c.customerSatisfaction]));
  return jobs.map((j) => ({
    serviceRequestId: String(j._id), number: j.number, status: j.status, service: nameOf.get(String(j.serviceId)) ?? null, customerName: nameOf.get(String(j.customerId)) ?? null,
    scheduledDate: j.scheduledDate ?? null, scheduledSlot: j.scheduledSlot ?? null, completedAt: j.completedAt ?? null, repeatVisit: j.isReopen === true,
    onTime: j.arrivedAt && j.slotEndAt ? j.arrivedAt <= j.slotEndAt : null, rating: ratingOf.get(String(j._id)) ?? null,
  }));
}

/** One person or company: the same numbers, their latest jobs and, for a company, its technicians. */
export async function partnerPerformance(kind: PartnerKind, id: string, query: Period & Pick<PerformanceQuery, 'businessCategory' | 'branchId'>, scope: DataScope, user: AccessTokenPayload) {
  if (isFieldRole(user.role)) throw new ForbiddenError('Only office staff can compare partners');
  if (!Types.ObjectId.isValid(id)) throw new NotFoundError('Partner not found');
  const filter = await jobFilter(query, scope, user);
  const [person] = await readPeople({ only: { kind, id } }, scope, user);
  if (!person) throw new NotFoundError('Partner not found');
  const [[row], technicians, latest] = await Promise.all([
    addNumbers([person], filter),
    kind === 'VENDOR' ? readPeople({ partnerType: 'VENDOR_TECHNICIAN', vendorId: id }, scope, user).then((people) => addNumbers(people, filter)) : [],
    latestJobs(person, filter),
  ]);
  return { ...row, technicians, latestJobs: latest, ...explained };
}

const everything = (user: AccessTokenPayload): AccessTokenPayload => ({ ...user, role: 'SUPER_ADMIN' });

/** A technician's own numbers; for an owner or manager, their company's. */
export async function myPerformance(period: Period, user: AccessTokenPayload) {
  if (!isFieldRole(user.role)) throw new ForbiddenError('These are the numbers of field staff');
  const [kind, id]: [PartnerKind, string | undefined] = user.role === 'VENDOR_TECHNICIAN' ? ['VENDOR_TECHNICIAN', user.sub]
    : user.vendorId ? ['VENDOR', user.vendorId] : ['EMPLOYEE', user.employeeId ?? String((await EmployeeModel.findOne({ userId: user.sub }).select('_id').lean())?._id ?? '')];
  if (!id) throw new NotFoundError('Your account has no technician profile yet');
  return { kind, numbers: (await partnerNumbers(kind, [id], periodOf(period))).get(id)!, ...explained };
}

/** An owner's or manager's company, with each of its technicians. */
export async function companyPerformance(period: Period, user: AccessTokenPayload) {
  if (!['VENDOR_OWNER', 'VENDOR_MANAGER'].includes(user.role) || !user.vendorId) throw new ForbiddenError('Only the owner or manager of a partner company sees these numbers');
  const filter = periodOf(period);
  const [numbers, technicians] = await Promise.all([
    partnerNumbers('VENDOR', [user.vendorId], filter),
    readPeople({ partnerType: 'VENDOR_TECHNICIAN', vendorId: user.vendorId }, 'ALL', everything(user)).then((people) => addNumbers(people, filter)),
  ]);
  return { numbers: numbers.get(user.vendorId)!, technicians, ...explained };
}

/** The old "technician performance" report, for its table and CSV file. */
export async function employeeReport(period: Period, branchId?: string) {
  const employees = await EmployeeModel.find(branchId ? { branchId } : {}).select('userId').lean();
  const ids = employees.map((e) => String(e._id));
  const users = new Map((await UserModel.find({ _id: { $in: employees.map((e) => e.userId) } }).select('name').lean()).map((u) => [String(u._id), u.name]));
  const nameOf = new Map(employees.map((e) => [String(e._id), users.get(String(e.userId)) ?? 'Employee']));
  const numbers = await partnerNumbers('EMPLOYEE', ids, { ...periodOf(period), ...(branchId ? { branchId } : {}) });
  return [...numbers].filter(([, n]) => n.assigned > 0 || n.completed > 0)
    .map(([employeeId, n]) => ({ employeeId, name: nameOf.get(employeeId)!, assigned: n.assigned, completed: n.completed, completionRate: n.completionRate, enoughJobs: n.enoughJobs }))
    .sort((a, b) => b.assigned - a.assigned);
}
