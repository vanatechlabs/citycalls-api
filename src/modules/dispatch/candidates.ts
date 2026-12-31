import { ClientSession, Types } from 'mongoose';
import { indiaDay } from '../../lib/indiaDate';
import { addressPoint, distanceMeters } from '../../lib/geoDistance';
import { ConflictError, NotFoundError } from '../../lib/errors';
import { ServiceModel } from '../catalog/catalog.model';
import { jobStatusesIn } from '../customer-profiles/requestStatus';
import { EmployeeModel } from '../employees/employees.model';
import { plainProfile, workingDaysOf } from '../onboarding/partnerProfile.service';
import type { PartnerProfile } from '../onboarding/partnerProfile';
import { BranchModel } from '../organization/organization.model';
import { OPEN_JOB_STATUSES, PartnerKind, PartnerNumbers, recentNumbers } from '../performance/partnerNumbers';
import { AssignmentHistoryModel } from '../service-requests/assignmentHistory.model';
import { IServiceRequest, ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { businessCategoryOfService, listBusinessCategories } from '../skills/businessCategory';
import { certificateRequiredSkills, resolveSkills, skillLabels } from '../skills/skills.service';
import { indiaMoment, toIndiaDay, weekdayOf } from '../time-slots/slotTime';
import { FieldLocationModel } from '../vendor-app/vendorApp.model';
import { UserModel } from '../users/users.model';
import { VendorModel, VendorTechnicianModel } from '../vendors/vendors.model';
import { getDispatchSettings } from './dispatchSettings';
import { Candidate, evaluate, isEligible, JobFacts, OtherJob, PerformanceBrief, PersonFacts } from './eligibility';
import { visitDay, visitWindow, windowFromText } from './visitWindow';

// Reads what the rules in eligibility.ts need to know about a job and about
// the people who could do it.

export type JobForMatching = Pick<IServiceRequest,
  'number' | 'status' | 'serviceId' | 'branchId' | 'addressSnapshot' | 'scheduledDate' | 'scheduledSlot' | 'slotStartAt' | 'slotEndAt'
  | 'assigneeType' | 'assigneeId' | 'vendorTechnicianUserId' | 'isReopen' | 'createdAt'> & { _id: unknown };

/** A phone seen longer ago than this says nothing about where its owner is now. */
const FRESH_LOCATION_MS = 2 * 60 * 60 * 1000;
const JOBS_PER_TECHNICIAN = 5;
const DAY_JOB_STATUSES = [...OPEN_JOB_STATUSES, ...jobStatusesIn('COMPLETED')];
const text = (value: unknown) => (value ? String(value) : undefined);

export interface JobContext {
  job: JobForMatching;
  facts: JobFacts;
  /** Start and end of the visit day in India. */
  day: { start: Date; end: Date };
  isToday: boolean;
  serviceName: string | null;
  /** Skill words on the service the Skill Master doesn't know, so they can't be checked. */
  unknownSkills: string[];
}

export async function loadJobContext(jobOrId: string | JobForMatching, options: { branchId?: string; now?: Date } = {}): Promise<JobContext> {
  const job = typeof jobOrId === 'string' ? await ServiceRequestModel.findById(jobOrId).lean<JobForMatching>() : jobOrId;
  if (!job) throw new NotFoundError('Service request not found');
  const now = options.now ?? new Date();
  const branchId = options.branchId ?? text(job.branchId);
  const [service, businessCategory, categories, branch, window] = await Promise.all([
    ServiceModel.findById(job.serviceId).select('name requiredSkills').lean(),
    businessCategoryOfService(String(job.serviceId)),
    listBusinessCategories(),
    branchId ? BranchModel.findById(branchId).select('coverage.pinCodes').lean() : null,
    job.slotStartAt && job.slotEndAt ? { slotStartAt: job.slotStartAt, slotEndAt: job.slotEndAt } : visitWindow(job.scheduledDate, job.scheduledSlot),
  ]);
  const { keys: requiredSkills, unmatched } = await resolveSkills(service?.requiredSkills ?? []);
  const [labels, certificateSkills] = await Promise.all([skillLabels(requiredSkills), certificateRequiredSkills(requiredSkills)]);
  const day = visitDay(job.scheduledDate, now);
  const dayKey = toIndiaDay(day.start);
  const { slotStartAt: start, slotEndAt: end } = window;
  const minutesInto = (at: Date) => Math.round((at.getTime() - indiaMoment(dayKey, '00:00').getTime()) / 60_000);
  return {
    job,
    facts: {
      id: String(job._id),
      serviceId: String(job.serviceId),
      businessCategory,
      categoryLabels: new Map(categories.map((c) => [c.key, c.label])),
      requiredSkills,
      skillLabels: labels,
      certificateSkills,
      pincode: job.addressSnapshot?.pinCode,
      branchId,
      branchPincodes: branch?.coverage?.pinCodes ?? [],
      weekday: weekdayOf(dayKey),
      visitEnd: end ?? day.end,
      slot: start && end ? { start, end, startMinutes: minutesInto(start), endMinutes: minutesInto(end) } : null,
    },
    day,
    isToday: dayKey === indiaDay(now),
    serviceName: service?.name ?? null,
    unknownSkills: unmatched,
  };
}

// ── Their other jobs ────────────────────────────────────────────────────────

interface PersonLoad { openJobs: number; sameDay: number; jobs: OtherJob[] }
type LoadJob = Pick<IServiceRequest, 'number' | 'status' | 'assigneeType' | 'assigneeId' | 'vendorTechnicianUserId' | 'scheduledDate' | 'scheduledSlot' | 'slotStartAt' | 'slotEndAt' | 'assignedAt' | 'createdAt'>;

export interface PeopleIds { employees: string[]; vendors: string[]; technicians: string[] }
const personKey = (kind: PartnerKind, id: unknown) => `${kind}:${String(id)}`;

/** Read inside the assigning transaction too, so two jobs can't take the same free hour of one person. */
export async function loadWorkload(ctx: JobContext, people: PeopleIds, session?: ClientSession): Promise<Map<string, PersonLoad>> {
  const owners = [
    ...(people.employees.length ? [{ assigneeType: 'EMPLOYEE', assigneeId: { $in: people.employees } }] : []),
    ...(people.vendors.length ? [{ assigneeType: 'VENDOR', assigneeId: { $in: people.vendors } }] : []),
    ...(people.technicians.length ? [{ vendorTechnicianUserId: { $in: people.technicians } }] : []),
  ];
  const loads = new Map<string, PersonLoad>();
  if (!owners.length) return loads;
  const rows = await ServiceRequestModel.find({
    _id: { $ne: ctx.job._id },
    $and: [
      { $or: owners },
      { $or: [{ status: { $in: OPEN_JOB_STATUSES } }, { status: { $in: DAY_JOB_STATUSES }, scheduledDate: { $gte: ctx.day.start, $lt: ctx.day.end } }] },
    ],
  }).select('number status assigneeType assigneeId vendorTechnicianUserId scheduledDate scheduledSlot slotStartAt slotEndAt assignedAt createdAt').session(session ?? null).lean<LoadJob[]>();

  const inDay = (at?: Date | null) => !!at && at >= ctx.day.start && at < ctx.day.end;
  for (const row of rows) {
    const open = OPEN_JOB_STATUSES.includes(row.status);
    // A job without a day counts for the day it was given out, so an old one can't fill every day.
    const thatDay = row.scheduledDate ? inDay(row.scheduledDate) : open && inDay(row.assignedAt ?? row.createdAt);
    const times = row.slotStartAt && row.slotEndAt ? row : row.scheduledDate && row.scheduledSlot ? windowFromText(row.scheduledDate, row.scheduledSlot) : null;
    const other: OtherJob = { number: row.number, start: times?.slotStartAt, end: times?.slotEndAt, slotLabel: row.scheduledSlot };
    const owned = [
      ...(row.assigneeType === 'EMPLOYEE' || row.assigneeType === 'VENDOR' ? [personKey(row.assigneeType, row.assigneeId)] : []),
      ...(row.vendorTechnicianUserId ? [personKey('VENDOR_TECHNICIAN', row.vendorTechnicianUserId)] : []),
    ];
    for (const key of owned) {
      const load = loads.get(key) ?? { openJobs: 0, sameDay: 0, jobs: [] };
      if (open) load.openJobs++;
      if (thatDay) load.sameDay++;
      if (thatDay && open) load.jobs.push(other);
      loads.set(key, load);
    }
  }
  return loads;
}

// ── The people ──────────────────────────────────────────────────────────────

const EMPTY_PROFILE: PersonFacts['profile'] = { businessCategories: [], skillKeys: [], certificates: [], pincodes: [], workingDays: [], confirmed: false };

function profileFacts(profile: PartnerProfile | undefined, fallback: Partial<PersonFacts['profile']> = {}): PersonFacts['profile'] {
  if (!profile) return { ...EMPTY_PROFILE, ...fallback };
  return {
    businessCategories: profile.businessCategories,
    skillKeys: profile.skillKeys,
    certificates: profile.certificates,
    pincodes: profile.preferredPincodes.length ? profile.preferredPincodes : fallback.pincodes ?? [],
    workingDays: profile.workingDays,
    ...(profile.workingHours ? { workingHours: profile.workingHours } : {}),
    confirmed: !!profile.confirmedAt,
  };
}

const brief = (n?: PartnerNumbers): PerformanceBrief | null => (n && (n.completed || n.accepted || n.ratingCount)
  ? { rating: n.rating, ratingCount: n.ratingCount, completionRate: n.completionRate, reopenRate: n.reopenRate, acceptanceRate: n.acceptanceRate }
  : null);

export interface PeopleQuery {
  /** Only these; without it everyone who could be considered. */
  only?: { employeeIds?: string[]; vendorIds?: string[]; technicianUserIds?: string[] };
  /** Also list each partner technician by name, not only the companies. */
  technicians?: boolean;
}

export interface People { facts: PersonFacts[]; ids: PeopleIds }

export async function loadPeople(ctx: JobContext, query: PeopleQuery = {}): Promise<People> {
  const { only } = query;
  const branchId = ctx.facts.branchId;
  const [employees, vendors] = await Promise.all([
    only ? (only.employeeIds?.length ? EmployeeModel.find({ _id: { $in: only.employeeIds } }).lean() : [])
      : branchId ? EmployeeModel.find({ branchId, active: true }).lean() : [],
    only ? (only.vendorIds?.length ? VendorModel.find({ _id: { $in: only.vendorIds } }).lean() : [])
      : VendorModel.find({ active: true, blacklisted: { $ne: true } }).lean(),
  ]);
  const vendorTechnicians = vendors.length ? await VendorTechnicianModel.find({ vendorId: { $in: vendors.map((v) => v._id) } }).lean() : [];
  const users = new Map((await UserModel.find({ _id: { $in: [...employees.map((e) => e.userId), ...vendorTechnicians.map((t) => t.userId)] } }).select('name mobile status vendorId role').lean())
    .map((u) => [String(u._id), u]));
  const loginProblem = (userId: unknown) => {
    const user = users.get(String(userId));
    return !user ? 'Has no login for the app' : user.status !== 'ACTIVE' ? 'Their login is switched off' : undefined;
  };
  const working = vendorTechnicians.filter((t) => t.active && !loginProblem(t.userId));
  const shown = only ? vendorTechnicians.filter((t) => only.technicianUserIds?.includes(String(t.userId))) : query.technicians ? working : [];

  const ids: PeopleIds = {
    employees: employees.map((e) => String(e._id)),
    vendors: vendors.map((v) => String(v._id)),
    technicians: shown.map((t) => String(t.userId)),
  };
  const destination = ctx.isToday ? addressPoint(ctx.job.addressSnapshot) : undefined;
  const approximate = ctx.job.addressSnapshot?.geoAccuracy === 'APPROXIMATE';
  const phones = [...employees.map((e) => e.userId), ...working.map((t) => t.userId)];
  const [loads, locations, employeeNumbers, vendorNumbers, technicianNumbers] = await Promise.all([
    loadWorkload(ctx, ids),
    destination && phones.length ? FieldLocationModel.find({ userId: { $in: phones }, at: { $gte: new Date(Date.now() - FRESH_LOCATION_MS) } }).lean() : [],
    recentNumbers('EMPLOYEE', ids.employees),
    recentNumbers('VENDOR', ids.vendors),
    recentNumbers('VENDOR_TECHNICIAN', ids.technicians),
  ]);
  const positions = new Map(locations.map((l) => [String(l.userId), l.geo]));
  const distanceTo = (userId: unknown): number | null => {
    const from = positions.get(String(userId));
    if (!from || !destination) return null;
    const km = distanceMeters(from, destination) / 1000;
    // Measured to the middle of a PIN code, a tenth of a kilometre means nothing.
    return approximate ? Math.max(1, Math.round(km)) : Math.round(km * 10) / 10;
  };
  const loadOf = (kind: PartnerKind, id: unknown, capacity: number) => {
    const load = loads.get(personKey(kind, id));
    return { workload: { openJobs: load?.openJobs ?? 0, sameDay: load?.sameDay ?? 0, capacity }, sameDayJobs: load?.jobs ?? [] };
  };

  const facts: PersonFacts[] = employees.map((e) => {
    const id = String(e._id);
    const user = users.get(String(e.userId));
    return {
      partnerType: 'EMPLOYEE', assigneeType: 'EMPLOYEE', assigneeId: id, technicianUserId: String(e.userId),
      name: user?.name ?? 'Employee', mobile: user?.mobile, branchId: text(e.branchId),
      inactiveReason: e.active === false ? 'Is not active' : loginProblem(e.userId),
      profile: profileFacts(plainProfile(e.partnerProfile), { workingDays: workingDaysOf(e.availability ?? []) }),
      distanceKm: distanceTo(e.userId),
      ...loadOf('EMPLOYEE', id, Math.max(1, e.dailyCapacity || JOBS_PER_TECHNICIAN)),
      performance: brief(employeeNumbers.get(id)),
    };
  });

  for (const v of vendors) {
    const id = String(v._id);
    const staff = working.filter((t) => String(t.vendorId) === id);
    const own = plainProfile(v.partnerProfile);
    const staffProfiles = staff.map((t) => plainProfile(t.partnerProfile)).filter((p) => !!p);
    const company = profileFacts(own, { pincodes: v.serviceAreas?.pinCodes ?? [] });
    const inactiveReason = v.blacklisted ? 'The company is blocked' : v.active === false ? 'The company is not active' : undefined;
    const offersService = (v.servicesOffered ?? []).some((s) => String(s) === ctx.facts.serviceId);
    if (!only || only.vendorIds?.includes(id)) {
      const distances = staff.map((t) => distanceTo(t.userId)).filter((d) => d !== null);
      facts.push({
        partnerType: 'VENDOR', assigneeType: 'VENDOR', assigneeId: id, name: v.companyName, inactiveReason,
        // A company can send whichever of its people has the skill or the
        // certificate; which work it may do at all is what the office approved.
        profile: {
          ...company,
          skillKeys: [...new Set([...company.skillKeys, ...staffProfiles.flatMap((p) => p.skillKeys)])],
          certificates: [...company.certificates, ...staffProfiles.flatMap((p) => p.certificates)],
        },
        offersService,
        distanceKm: distances.length ? Math.min(...distances) : null,
        ...loadOf('VENDOR', id, Math.max(1, staff.length) * JOBS_PER_TECHNICIAN),
        sameDayJobs: [],
        performance: brief(vendorNumbers.get(id)),
      });
    }
    for (const t of shown.filter((x) => String(x.vendorId) === id)) {
      const user = users.get(String(t.userId));
      const profile = profileFacts(plainProfile(t.partnerProfile), { pincodes: company.pincodes });
      facts.push({
        partnerType: 'VENDOR_TECHNICIAN', assigneeType: 'VENDOR', assigneeId: id, technicianUserId: String(t.userId),
        name: user?.name ?? 'Technician', mobile: user?.mobile, vendorName: v.companyName,
        inactiveReason: inactiveReason ?? (t.active === false ? 'Is not active' : loginProblem(t.userId)),
        // Works only within what the office approved for the company.
        ...(ctx.facts.businessCategory && company.businessCategories.length && !company.businessCategories.includes(ctx.facts.businessCategory)
          ? { notApprovedReason: `${v.companyName} is not approved for ${ctx.facts.categoryLabels.get(ctx.facts.businessCategory) ?? ctx.facts.businessCategory} work` } : {}),
        profile: { ...profile, pincodes: profile.pincodes.length ? profile.pincodes : company.pincodes },
        offersService,
        distanceKm: distanceTo(t.userId),
        ...loadOf('VENDOR_TECHNICIAN', t.userId, JOBS_PER_TECHNICIAN),
        performance: brief(technicianNumbers.get(String(t.userId))),
      });
    }
  }
  return { facts, ids };
}

// ── Who said no ─────────────────────────────────────────────────────────────

export interface Declined { assigneeType?: string; assigneeId?: string; technicianUserId?: string; reason: string }

/** Everybody who turned this job down, let it lapse or gave it back. */
export async function whoDeclined(serviceRequestId: string): Promise<Declined[]> {
  const rows = await AssignmentHistoryModel.find({ serviceRequestId, action: { $in: ['REJECTED', 'ESCALATED'] } })
    .select('action reason toAssigneeType toAssigneeId toTechnicianUserId').sort({ timestamp: 1 }).lean();
  return rows.map((r) => ({
    assigneeType: r.toAssigneeType, assigneeId: text(r.toAssigneeId), technicianUserId: text(r.toTechnicianUserId),
    reason: r.action === 'ESCALATED' ? 'Did not answer in time' : r.reason ? `Said no: ${r.reason}` : 'Said no',
  }));
}

const declinedReason = (c: Candidate, declined: Declined[]) => declined.find((d) => d.assigneeType === c.assigneeType && d.assigneeId === c.assigneeId
  // One technician's no is not the no of a colleague; the company's own is everybody's.
  && (c.partnerType !== 'VENDOR_TECHNICIAN' || !d.technicianUserId || d.technicianUserId === c.technicianUserId))?.reason;

// ── Answers ─────────────────────────────────────────────────────────────────

const isCurrent = (job: JobForMatching, person: PersonFacts) => job.assigneeType === person.assigneeType && text(job.assigneeId) === person.assigneeId
  && !['REASSIGNMENT_REQUIRED'].includes(job.status)
  && (person.partnerType !== 'VENDOR_TECHNICIAN' || text(job.vendorTechnicianUserId) === person.technicianUserId);

export interface Ranking { ctx: JobContext; candidates: Candidate[] }

/** Everyone who could be considered, best first, each with what speaks for and against them. */
export async function rankCandidates(jobOrId: string | JobForMatching, options: { branchId?: string; technicians?: boolean; now?: Date } = {}): Promise<Ranking> {
  const ctx = await loadJobContext(jobOrId, options);
  const [people, settings, declined] = await Promise.all([loadPeople(ctx, { technicians: options.technicians }), getDispatchSettings(), whoDeclined(ctx.facts.id)]);
  const candidates = people.facts.map((person) => {
    const candidate = evaluate(ctx.facts, person, settings.weights, isCurrent(ctx.job, person) ? { currentLabel: 'Has this job now' } : {});
    const no = declinedReason(candidate, declined);
    return no ? { ...candidate, declinedReason: no } : candidate;
  });
  candidates.sort((a, b) => Number(isEligible(b)) - Number(isEligible(a)) || Number(!!a.declinedReason) - Number(!!b.declinedReason) || b.score - a.score || a.name.localeCompare(b.name));
  return { ctx, candidates };
}

export interface ChosenPerson { assigneeType: 'EMPLOYEE' | 'VENDOR'; assigneeId: string; technicianUserId?: string }

export interface Check { ctx: JobContext; person: PersonFacts; ids: PeopleIds; candidate: Candidate; weights: Parameters<typeof evaluate>[2] }

/** The same rules for one chosen person. */
export async function checkPerson(jobOrId: string | JobForMatching, chosen: ChosenPerson, options: { branchId?: string; now?: Date } = {}): Promise<Check> {
  const ctx = await loadJobContext(jobOrId, options);
  const technician = chosen.assigneeType === 'VENDOR' ? chosen.technicianUserId : undefined;
  const { facts, ids } = await loadPeople(ctx, { only: chosen.assigneeType === 'EMPLOYEE'
    ? { employeeIds: [chosen.assigneeId] }
    : { vendorIds: [chosen.assigneeId], technicianUserIds: technician ? [technician] : [] } });
  const person = facts.find((p) => (technician ? p.technicianUserId === technician : p.partnerType !== 'VENDOR_TECHNICIAN'));
  if (!person) {
    throw new ConflictError(chosen.assigneeType === 'EMPLOYEE' ? 'Choose an active employee in the selected branch' : technician ? 'Choose an active technician belonging to this vendor' : 'Choose an active vendor', 'ASSIGNEE_NOT_FOUND');
  }
  const { weights } = await getDispatchSettings();
  return { ctx, person, ids, candidate: evaluate(ctx.facts, person, weights), weights };
}

/** The time and load questions once more, as seen by the transaction that hands the job over. */
export async function recheckLoad(check: Check, session: ClientSession): Promise<Candidate> {
  const { person, ctx } = check;
  const kind: PartnerKind = person.partnerType;
  const load = (await loadWorkload(ctx, {
    employees: kind === 'EMPLOYEE' ? [person.assigneeId] : [],
    vendors: kind === 'VENDOR' ? [person.assigneeId] : [],
    technicians: kind === 'VENDOR_TECHNICIAN' ? [person.technicianUserId!] : [],
  }, session)).get(personKey(kind, kind === 'VENDOR_TECHNICIAN' ? person.technicianUserId : person.assigneeId));
  return evaluate(ctx.facts, {
    ...person,
    workload: { ...person.workload, openJobs: load?.openJobs ?? 0, sameDay: load?.sameDay ?? 0 },
    sameDayJobs: kind === 'VENDOR' ? [] : load?.jobs ?? [],
  }, check.weights);
}

export const validId = (id: string) => Types.ObjectId.isValid(id) && String(new Types.ObjectId(id)) === id.toLowerCase();
