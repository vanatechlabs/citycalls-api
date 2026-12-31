import { AppError } from '../../lib/errors';
import type { PartnerCertificate } from '../onboarding/partnerProfile';
import type { AssigneeType } from '../service-requests/serviceRequests.model';
import { toMinutes } from '../time-slots/slotTime';
import type { DispatchWeights } from './dispatchSettings';

// The one place that decides whether somebody can do a job, and how good a
// match they are. Everything it needs is passed in, so assigning by hand,
// reassigning, dispatching, repeat visits, the automatic queue and the
// suggestion lists can never disagree. candidates.ts reads the facts.

export const HARD_BLOCKERS = ['CATEGORY_MISMATCH', 'SKILL_MISSING', 'CERTIFICATE_MISSING', 'CERTIFICATE_EXPIRED', 'NOT_APPROVED', 'INACTIVE', 'BRANCH_OUT_OF_SCOPE'] as const;
export const SOFT_BLOCKERS = ['OUTSIDE_AREA', 'DAY_OFF', 'OUTSIDE_HOURS', 'SLOT_CONFLICT', 'CAPACITY_FULL', 'PROFILE_INCOMPLETE'] as const;
export type BlockerCode = (typeof HARD_BLOCKERS)[number] | (typeof SOFT_BLOCKERS)[number];

export interface Blocker { code: BlockerCode; message: string; hard: boolean }

export type PartnerType = 'EMPLOYEE' | 'VENDOR' | 'VENDOR_TECHNICIAN';

/** What the job needs. */
export interface JobFacts {
  id: string;
  serviceId: string;
  /** Null when the service or its category no longer exists: then nobody is ruled out by category. */
  businessCategory: string | null;
  categoryLabels: Map<string, string>;
  /** SKILL keys; everyone sent must have all of them. */
  requiredSkills: string[];
  skillLabels: Map<string, string>;
  /** The required skills that need a checked certificate. */
  certificateSkills: string[];
  pincode?: string;
  branchId?: string;
  /** PIN codes the branch serves, for staff who set no area of their own. */
  branchPincodes: string[];
  /** 0 = Sunday, in India, of the visit day. */
  weekday: number;
  visitEnd: Date;
  /** Known only when the booked slot has real times. */
  slot: { start: Date; end: Date; startMinutes: number; endMinutes: number } | null;
}

export interface OtherJob { number: string; start?: Date; end?: Date; slotLabel?: string }

export interface PersonFacts {
  partnerType: PartnerType;
  assigneeType: 'EMPLOYEE' | 'VENDOR';
  assigneeId: string;
  technicianUserId?: string;
  name: string;
  mobile?: string;
  vendorName?: string;
  branchId?: string;
  /** Why they can't be given anything at all, in words; missing = active. */
  inactiveReason?: string;
  notApprovedReason?: string;
  profile: {
    businessCategories: string[];
    skillKeys: string[];
    certificates: PartnerCertificate[];
    pincodes: string[];
    workingDays: number[];
    workingHours?: { start: string; end: string };
    /** A person, not the backfill, has checked it. */
    confirmed: boolean;
  };
  /** The catalogue says this company offers exactly this service. */
  offersService?: boolean;
  /** Only when their phone was seen recently and the visit is today. */
  distanceKm: number | null;
  workload: { openJobs: number; sameDay: number; capacity: number };
  /** Their other jobs on the visit day. Empty for a company: it can send different people. */
  sameDayJobs: OtherJob[];
  performance: PerformanceBrief | null;
}

export interface PerformanceBrief {
  rating: number | null;
  ratingCount: number;
  completionRate: number | null;
  reopenRate: number | null;
  acceptanceRate: number | null;
}

export interface Candidate {
  assigneeType: 'EMPLOYEE' | 'VENDOR';
  assigneeId: string;
  technicianUserId?: string;
  branchId?: string;
  name: string;
  mobile?: string;
  partnerType: PartnerType;
  vendorName?: string;
  businessCategories: string[];
  matchingSkills: string[];
  missingSkills: string[];
  certificates: { name: string; status: string; expiresAt: Date | null }[];
  serviceArea: { matches: boolean; pincodes: string[] };
  distanceKm: number | null;
  availability: { available: boolean; reason?: string };
  workload: { openJobs: number; sameDay: number; capacity: number };
  performance: PerformanceBrief | null;
  score: number;
  reasons: string[];
  blockers: Blocker[];
  profileConfirmed: boolean;
  current?: boolean;
  declinedReason?: string;
}

const HARD = new Set<string>(HARD_BLOCKERS);
const DAY_NAMES = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const dateText = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const percent = (rate: number) => `${Math.round(rate * 100)}%`;
const list = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] ?? '');
const clock = (hhmm: string) => {
  const m = toMinutes(hhmm);
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

type CertificateState = 'OK' | 'EXPIRED' | 'WAITING' | 'REJECTED' | 'NONE';

/** The best certificate a person holds for a skill, judged on the day of the visit. */
function certificateFor(skill: string, certificates: PartnerCertificate[], visitEnd: Date): { state: CertificateState; expiresAt?: Date } {
  const held = certificates.filter((c) => c.skillKey === skill);
  const valid = held.find((c) => c.status === 'VERIFIED' && (!c.expiresAt || c.expiresAt >= visitEnd));
  if (valid) return { state: 'OK', expiresAt: valid.expiresAt };
  const expired = held.find((c) => c.status === 'VERIFIED');
  if (expired) return { state: 'EXPIRED', expiresAt: expired.expiresAt };
  if (held.some((c) => c.status === 'PENDING')) return { state: 'WAITING' };
  return { state: held.length ? 'REJECTED' : 'NONE' };
}

const overlaps = (a: { start: Date; end: Date }, b: { start: Date; end: Date }) => a.start < b.end && b.start < a.end;

export function evaluate(job: JobFacts, person: PersonFacts, weights: DispatchWeights, options: { currentLabel?: string } = {}): Candidate {
  const { profile, workload } = person;
  const blockers: Blocker[] = [];
  const reasons: string[] = [];
  const block = (code: BlockerCode, message: string) => blockers.push({ code, message, hard: HARD.has(code) });
  const category = (key: string) => job.categoryLabels.get(key) ?? key;
  const skill = (key: string) => job.skillLabels.get(key) ?? key;
  const profileSet = profile.businessCategories.length > 0;

  if (person.inactiveReason) block('INACTIVE', person.inactiveReason);
  if (person.notApprovedReason) block('NOT_APPROVED', person.notApprovedReason);
  if (job.branchId && person.branchId && person.branchId !== job.branchId) block('BRANCH_OUT_OF_SCOPE', 'Works for another branch');

  // What they do. An empty profile says nothing either way, so it is a gap to
  // fill and not a mismatch.
  const matchingSkills = job.requiredSkills.filter((key) => profile.skillKeys.includes(key));
  const missingSkills = job.requiredSkills.filter((key) => !profile.skillKeys.includes(key));
  if (!profileSet) {
    block('PROFILE_INCOMPLETE', 'Profile is not filled in: nobody has said which work they do');
  } else {
    if (job.businessCategory && !profile.businessCategories.includes(job.businessCategory)) {
      block('CATEGORY_MISMATCH', `This is ${category(job.businessCategory)} work; they do ${list(profile.businessCategories.map(category))}`);
    } else if (job.businessCategory) {
      reasons.push(`Does ${category(job.businessCategory)} work`);
    }
    if (missingSkills.length) block('SKILL_MISSING', `Does not have the skill ${list(missingSkills.map(skill))}`);
    for (const key of job.certificateSkills.filter((k) => !missingSkills.includes(k))) {
      const held = certificateFor(key, profile.certificates, job.visitEnd);
      if (held.state === 'OK') reasons.push(`Certificate for ${skill(key)} is checked${held.expiresAt ? `, valid until ${dateText(held.expiresAt)}` : ''}`);
      else if (held.state === 'EXPIRED') block('CERTIFICATE_EXPIRED', `Certificate for ${skill(key)} ${held.expiresAt && held.expiresAt < new Date() ? 'expired' : 'ends before the visit,'} on ${held.expiresAt ? dateText(held.expiresAt) : 'an unknown date'}`);
      else block('CERTIFICATE_MISSING', held.state === 'WAITING' ? `Certificate for ${skill(key)} is still waiting to be checked` : held.state === 'REJECTED' ? `Certificate for ${skill(key)} was not accepted` : `Has no certificate for ${skill(key)}`);
    }
    if (matchingSkills.length) reasons.push(`Knows ${list(matchingSkills.map(skill))}`);
  }

  // Where they work.
  const ownArea = profile.pincodes.length > 0;
  const branchArea = person.assigneeType === 'EMPLOYEE' && !ownArea;
  const inArea = !job.pincode || (branchArea ? !job.branchPincodes.length || job.branchPincodes.includes(job.pincode) : profile.pincodes.includes(job.pincode));
  if (!inArea) {
    block('OUTSIDE_AREA', ownArea ? `${job.pincode} is not in their service area` : branchArea ? `${job.pincode} is outside the branch’s area` : 'Has not listed any service area');
  } else if (job.pincode) {
    reasons.push(branchArea ? 'Works in the whole branch area' : `Works in ${job.pincode}`);
  }
  if (person.distanceKm !== null) reasons.push(`${person.distanceKm} km away right now`);

  // When they work.
  let timeProblem: string | undefined;
  const timeBlock = (code: BlockerCode, message: string) => { timeProblem ??= message; block(code, message); };
  if (profile.workingDays.length && !profile.workingDays.includes(job.weekday)) timeBlock('DAY_OFF', `Does not work on ${DAY_NAMES[job.weekday]}`);
  if (job.slot && profile.workingHours) {
    const { start, end } = profile.workingHours;
    if (job.slot.startMinutes < toMinutes(start) || job.slot.endMinutes > toMinutes(end)) timeBlock('OUTSIDE_HOURS', `Works only from ${clock(start)} to ${clock(end)}`);
  }
  const slot = job.slot;
  const clash = slot ? person.sameDayJobs.find((other) => other.start && other.end && overlaps(slot, { start: other.start, end: other.end })) : undefined;
  if (clash) timeBlock('SLOT_CONFLICT', `Already has job ${clash.number}${clash.slotLabel ? ` at ${clash.slotLabel}` : ' at that time'}`);
  if (workload.sameDay >= workload.capacity) timeBlock('CAPACITY_FULL', `Day is full: ${workload.sameDay} of ${workload.capacity} jobs`);
  else reasons.push(workload.sameDay ? `${workload.sameDay} of ${workload.capacity} jobs that day` : 'No other job that day');

  // How well they do.
  const perf = person.performance;
  if (perf?.rating != null) reasons.push(`Rated ${perf.rating} by ${perf.ratingCount} customer${perf.ratingCount === 1 ? '' : 's'}`);
  if (perf?.completionRate != null) reasons.push(`Finishes ${percent(perf.completionRate)} of the jobs they accept`);
  if (perf?.reopenRate) reasons.push(`${percent(perf.reopenRate)} of their jobs needed a repeat visit`);
  if (person.offersService) reasons.push('Offers exactly this service');
  if (profileSet && !profile.confirmed) reasons.push('Profile was filled in by the system. Check and save it once, so automatic assignment can use it');

  // The score only puts people in order. It never lets anybody past a blocker.
  const hasCertificate = job.certificateSkills.length > 0 && job.certificateSkills.every((k) => certificateFor(k, profile.certificates, job.visitEnd).state === 'OK');
  const parts: DispatchWeights = {
    skill: !profileSet || missingSkills.length ? 0 : 0.7 + (person.offersService || hasCertificate ? 0.3 : matchingSkills.length ? 0.2 : 0),
    location: person.distanceKm !== null ? Math.max(0, 1 - person.distanceKm / 25) : !inArea ? 0.1 : ownArea ? 0.7 : 0.5,
    availability: timeProblem ? 0 : 1,
    workload: Math.max(0, 1 - workload.sameDay / Math.max(1, workload.capacity)),
    performance: performanceScore(perf),
  };
  const keys = Object.keys(parts) as (keyof DispatchWeights)[];
  const total = keys.reduce((sum, key) => sum + Math.max(0, weights[key]), 0) || 1;
  const score = Math.round((keys.reduce((sum, key) => sum + Math.max(0, weights[key]) * parts[key], 0) / total) * 100);

  return {
    assigneeType: person.assigneeType,
    assigneeId: person.assigneeId,
    ...(person.technicianUserId ? { technicianUserId: person.technicianUserId } : {}),
    ...(person.branchId ? { branchId: person.branchId } : {}),
    name: person.name,
    ...(person.mobile ? { mobile: person.mobile } : {}),
    partnerType: person.partnerType,
    ...(person.vendorName ? { vendorName: person.vendorName } : {}),
    businessCategories: profile.businessCategories,
    matchingSkills: matchingSkills.map(skill),
    missingSkills: missingSkills.map(skill),
    certificates: profile.certificates.map((c) => ({ name: c.name, status: c.status === 'VERIFIED' && c.expiresAt && c.expiresAt < job.visitEnd ? 'EXPIRED' : c.status, expiresAt: c.expiresAt ?? null })),
    serviceArea: { matches: inArea, pincodes: ownArea ? profile.pincodes : branchArea ? job.branchPincodes : [] },
    distanceKm: person.distanceKm,
    availability: { available: !timeProblem, ...(timeProblem ? { reason: timeProblem } : {}) },
    workload,
    performance: perf,
    score,
    reasons,
    blockers,
    profileConfirmed: profileSet && profile.confirmed,
    ...(options.currentLabel ? { current: true } : {}),
  };
}

/** 0 to 1; somebody new sits in the middle instead of at the bottom, so they get a first job. */
function performanceScore(perf: PerformanceBrief | null): number {
  const parts: [number, number][] = [];
  if (perf?.rating != null && perf.ratingCount >= 2) parts.push([(perf.rating - 1) / 4, 3]);
  if (perf?.completionRate != null) parts.push([perf.completionRate, 1]);
  if (perf?.reopenRate != null) parts.push([1 - perf.reopenRate, 1]);
  if (perf?.acceptanceRate != null) parts.push([perf.acceptanceRate, 1]);
  if (!parts.length) return 0.6;
  return parts.reduce((sum, [value, weight]) => sum + value * weight, 0) / parts.reduce((sum, [, weight]) => sum + weight, 0);
}

export const isEligible = (candidate: Pick<Candidate, 'blockers'>) => candidate.blockers.length === 0;
export const onlySoft = (blockers: Blocker[]) => blockers.length > 0 && blockers.every((b) => !b.hard);

/** Who may send somebody despite a soft problem. */
export const OVERRIDE_ROLES = ['SUPER_ADMIN', 'ADMIN', 'BRANCH_MANAGER'];

/** 409 with every reason, so the screen can show them and offer an override where one is allowed. */
export class IneligibleAssigneeError extends AppError {
  constructor(name: string, public readonly blockers: Blocker[], public readonly assignee?: { assigneeType: AssigneeType; assigneeId: string }) {
    const why = blockers.map((b) => b.message).join('. ');
    super(409, `${name} can't take this job. ${why}.`, [
      { field: 'assigneeId', code: 'INELIGIBLE_ASSIGNEE', message: `${name} can't take this job. ${why}.` },
      ...blockers.map((b) => ({ field: 'assigneeId', code: b.code, message: b.message, hard: b.hard })),
    ]);
  }
}
