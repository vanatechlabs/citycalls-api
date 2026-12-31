import { randomUUID } from 'crypto';
import { hostname } from 'os';
import { FilterQuery, Types } from 'mongoose';
import { AppError, ConflictError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { officeRecipients, notifyUsers } from '../../lib/jobNotifications';
import { logActivity } from '../../lib/auditLog';
import { CustomerModel } from '../customers/customers.model';
import { ServiceModel } from '../catalog/catalog.model';
import { jobStatusesIn } from '../customer-profiles/requestStatus';
import { IServiceRequest, ServiceRequestModel, ServiceRequestStatus } from '../service-requests/serviceRequests.model';
import { businessCategoryOfService } from '../skills/businessCategory';
import { DataScope } from '../users/users.types';
import { rankCandidates } from './candidates';
import { getDispatchSettings, ruleFor } from './dispatchSettings';
import { AttemptResult, DispatchAttemptModel, DispatchQueueEntry, DispatchQueueModel, QueueStatus, WAITING_REASONS, WaitingReason } from './dispatchQueue.model';
import { assignJob, officeJob } from './dispatch.service';
import { IneligibleAssigneeError, isEligible } from './eligibility';
import { isOpenAt, nextOpenMoment } from './officeHours';
import { visitDay } from './visitWindow';

// The automatic part of handing out jobs. Everything it knows is in MongoDB:
// a try is claimed with a lease that runs out by itself, and assignJob() lets
// only one assignment of a job through, so neither a restart nor a second
// server can lose a job or give it out twice.

/** Nobody has these jobs. A job given to a team was handed out by a person and is left alone. */
export const UNASSIGNED = jobStatusesIn('UNASSIGNED') as ServiceRequestStatus[];

/** This server, in leases. */
export const WORKER_ID = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
/** Longer than any try takes; after it another server may take over. */
const LEASE_MS = 2 * 60_000;
/** How many of the best matches are tried when the first ones get another job at that very moment. */
const PICKS_PER_TRY = 5;
const MINUTE = 60_000;

type Settings = Awaited<ReturnType<typeof getDispatchSettings>>;
type QueueJob = Pick<IServiceRequest, 'number' | 'status' | 'serviceId' | 'branchId' | 'createdAt' | 'createdBy' | 'scheduledDate' | 'scheduledSlot' | 'slotEndAt'> & { _id: Types.ObjectId };
const JOB_FIELDS = 'number status serviceId branchId createdAt createdBy scheduledDate scheduledSlot slotEndAt';
const isUnassigned = (job: Pick<IServiceRequest, 'status'>) => UNASSIGNED.includes(job.status);

// ── In and out of the queue ─────────────────────────────────────────────────

/** Starts (or restarts) the wait of a job nobody has. Does nothing for jobs from before automatic assignment was switched on. */
export async function queueJob(serviceRequestId: string, because: WaitingReason, now = new Date()): Promise<DispatchQueueEntry | null> {
  const [job, settings] = await Promise.all([ServiceRequestModel.findById(serviceRequestId).select(JOB_FIELDS).lean<QueueJob>(), getDispatchSettings()]);
  if (!job || !isUnassigned(job) || !settings.enabledAt || job.createdAt < settings.enabledAt) return null;
  const rule = ruleFor(settings, { serviceId: String(job.serviceId), businessCategory: await businessCategoryOfService(job.serviceId) });
  const byHand = rule.mode === 'MANUAL';
  const start = {
    status: byHand ? 'DONE' as const : 'WAITING' as const,
    because, waitingSince: now, attempts: 0,
    dueAt: nextOpenMoment(new Date(now.getTime() + (rule.mode === 'AUTO' ? 0 : rule.delayMinutes) * MINUTE), settings.workingHours),
    ...(byHand ? { closedBecause: 'BY_HAND' as const } : {}),
  };
  const restarted = await DispatchQueueModel.findOneAndUpdate(
    { serviceRequestId: job._id, status: 'DONE' },
    { $set: start, $unset: { escalatedAt: 1, lastAttemptAt: 1, lastReason: 1, lease: 1, pausedBy: 1, ...(byHand ? {} : { closedBecause: 1 }) } },
    { new: true },
  ).lean<DispatchQueueEntry>();
  if (restarted) return restarted;
  try {
    // Already waiting: its clock keeps running.
    return await DispatchQueueModel.findOneAndUpdate({ serviceRequestId: job._id }, { $setOnInsert: start }, { new: true, upsert: true }).lean<DispatchQueueEntry>();
  } catch (error) {
    // Queued by another server at the same moment.
    if ((error as { code?: number }).code !== 11000) throw error;
    return DispatchQueueModel.findOne({ serviceRequestId: job._id }).lean<DispatchQueueEntry>();
  }
}

const closeEntry = (serviceRequestId: Types.ObjectId, closedBecause: NonNullable<DispatchQueueEntry['closedBecause']>) =>
  DispatchQueueModel.updateOne({ serviceRequestId, status: { $ne: 'DONE' } }, { $set: { status: 'DONE', closedBecause }, $unset: { lease: 1 } });

/**
 * Finds jobs that should be waiting but aren't: the server stopped between
 * saving a job and queueing it, or a job came back by a way that doesn't
 * announce itself. Returns how many were added.
 */
export async function adoptMissedJobs(now = new Date()): Promise<number> {
  const { enabledAt } = await getDispatchSettings();
  if (!enabledAt) return 0;
  const jobs = await ServiceRequestModel.find({ status: { $in: UNASSIGNED }, createdAt: { $gte: enabledAt } }).select('rejection isReopen').lean();
  if (!jobs.length) return 0;
  const entries = new Map((await DispatchQueueModel.find({ serviceRequestId: { $in: jobs.map((j) => j._id) } }).select('serviceRequestId status closedBecause').lean()).map((e) => [String(e.serviceRequestId), e]));
  let added = 0;
  for (const job of jobs) {
    const entry = entries.get(String(job._id));
    if (entry && (entry.status !== 'DONE' || entry.closedBecause === 'BY_HAND')) continue;
    const because: WaitingReason = job.rejection?.at ? (job.rejection.byUserId ? 'REJECTED' : 'NOT_ACCEPTED') : job.isReopen ? 'REOPENED' : 'NEW';
    if (await queueJob(String(job._id), because, now)) added += 1;
  }
  return added;
}

/** After the settings changed: jobs already waiting follow the new rules. */
export async function reapplyRules(): Promise<void> {
  const settings = await getDispatchSettings();
  const waiting = await DispatchQueueModel.find({ status: 'WAITING' }).lean<DispatchQueueEntry[]>();
  const jobs = new Map((await ServiceRequestModel.find({ _id: { $in: waiting.map((e) => e.serviceRequestId) } }).select('serviceId').lean()).map((j) => [String(j._id), j]));
  for (const entry of waiting) {
    const job = jobs.get(String(entry.serviceRequestId));
    if (!job) continue;
    const rule = ruleFor(settings, { serviceId: String(job.serviceId), businessCategory: await businessCategoryOfService(job.serviceId) });
    if (rule.mode === 'MANUAL') await closeEntry(entry.serviceRequestId, 'BY_HAND');
    else if (!entry.attempts) {
      const dueAt = nextOpenMoment(new Date(entry.waitingSince.getTime() + (rule.mode === 'AUTO' ? 0 : rule.delayMinutes) * MINUTE), settings.workingHours);
      await DispatchQueueModel.updateOne({ _id: entry._id, status: 'WAITING', attempts: 0 }, { $set: { dueAt } });
    }
  }
}

// ── One try ─────────────────────────────────────────────────────────────────

/** Takes one entry for this server. The attempt is counted here, so a job that crashes the server can't be tried for ever. */
async function claim(filter: FilterQuery<DispatchQueueEntry>, owner: string, now: Date): Promise<{ entry: DispatchQueueEntry; before: DispatchQueueEntry } | null> {
  const before = await DispatchQueueModel.findOneAndUpdate(
    { ...filter, $or: [{ lease: { $exists: false } }, { 'lease.until': { $lte: now } }] },
    { $set: { lease: { owner, until: new Date(now.getTime() + LEASE_MS) }, lastAttemptAt: now }, $inc: { attempts: 1 } },
    { new: false, sort: { dueAt: 1 } },
  ).lean<DispatchQueueEntry>();
  if (!before) return null;
  if (before.lease) {
    await DispatchAttemptModel.create({ serviceRequestId: before.serviceRequestId, at: now, attempt: before.attempts, trigger: 'TIMER', result: 'INTERRUPTED', reason: 'The server stopped during this try, so it is tried again' });
  }
  return { entry: { ...before, attempts: before.attempts + 1 }, before };
}

interface Outcome { result: AttemptResult; reason: string; considered: number; eligible: number; assignee?: { assigneeType: string; assigneeId: string; name: string } }

const none = (result: AttemptResult, reason: string, considered = 0): Outcome => ({ result, reason, considered, eligible: 0 });

/** Why the nearest ones could not go, most common reason first. */
function whyNobody(candidates: Awaited<ReturnType<typeof rankCandidates>>['candidates']): string {
  if (!candidates.length) return 'No employee or partner company is set up for this branch';
  const counts = new Map<string, number>();
  for (const c of candidates) {
    const why = c.blockers[0]?.code ?? (c.declinedReason ? 'DECLINED' : c.profileConfirmed ? 'BUSY' : 'NOT_CONFIRMED');
    counts.set(why, (counts.get(why) ?? 0) + 1);
  }
  const words: Record<string, string> = {
    CATEGORY_MISMATCH: 'do other kinds of work', SKILL_MISSING: 'lack the skill', CERTIFICATE_MISSING: 'lack a checked certificate', CERTIFICATE_EXPIRED: 'have an expired certificate',
    NOT_APPROVED: 'are not approved', INACTIVE: 'are not active', BRANCH_OUT_OF_SCOPE: 'belong to another branch', OUTSIDE_AREA: 'do not work in this area', DAY_OFF: 'are off that day',
    OUTSIDE_HOURS: 'do not work at that time', SLOT_CONFLICT: 'have another job at that time', CAPACITY_FULL: 'have a full day', PROFILE_INCOMPLETE: 'have no profile yet',
    DECLINED: 'already said no', NOT_CONFIRMED: 'have a profile nobody has checked', BUSY: 'got another job just now',
  };
  const parts = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([code, n]) => `${n} ${words[code] ?? code}`);
  return `Nobody is free and suitable: ${parts.join(', ')}`;
}

async function pickAndAssign(job: QueueJob, now: Date): Promise<Outcome> {
  if (!job.branchId) return none('NO_BRANCH', 'No branch covers this address. Choose a branch first');
  if (job.scheduledDate && (job.slotEndAt ?? visitDay(job.scheduledDate).end) <= now) return none('TOO_LATE', 'The booked time has passed. Agree a new time with the customer');
  const { candidates } = await rankCandidates(String(job._id), { now });
  // A profile the system filled in by itself must be looked at once by a person.
  const suitable = candidates.filter((c) => isEligible(c) && c.profileConfirmed && !c.declinedReason);
  for (const pick of suitable.slice(0, PICKS_PER_TRY)) {
    try {
      await assignJob(String(job._id), { assigneeType: pick.assigneeType, assigneeId: pick.assigneeId, method: 'RULE_ENGINE', reason: `Best match: ${pick.reasons.slice(0, 3).join(', ')}` },
        // Nobody acts here; like other automatic steps it is written down under whoever booked, marked as automatic.
        { sub: String(job.createdBy), role: 'SUPER_ADMIN' }, {}, { expectStatus: UNASSIGNED });
      return { result: 'ASSIGNED', reason: `Given to ${pick.name} (match ${pick.score})`, considered: candidates.length, eligible: suitable.length, assignee: { assigneeType: pick.assigneeType, assigneeId: pick.assigneeId, name: pick.name } };
    } catch (error) {
      // They got another job a moment ago: the next best one then.
      if (error instanceof IneligibleAssigneeError) continue;
      throw error;
    }
  }
  return { ...none('NOBODY', whyNobody(candidates), candidates.length), eligible: suitable.length };
}

async function runClaimed(entry: DispatchQueueEntry, options: { owner: string; now: Date; trigger: 'TIMER' | 'RUN_NOW'; actor?: AccessTokenPayload; settings: Settings }): Promise<Outcome> {
  const { owner, now, settings } = options;
  const mine = { _id: entry._id, 'lease.owner': owner };
  let job = await ServiceRequestModel.findById(entry.serviceRequestId).select(JOB_FIELDS).lean<QueueJob>();
  let outcome: Outcome;
  if (!job || !isUnassigned(job)) outcome = none('ALREADY_ASSIGNED', job ? 'Somebody already has this job, or it was closed' : 'The job no longer exists');
  else {
    try {
      outcome = await pickAndAssign(job, now);
    } catch (error) {
      job = await ServiceRequestModel.findById(entry.serviceRequestId).select(JOB_FIELDS).lean<QueueJob>();
      if (!job || !isUnassigned(job)) outcome = none('ALREADY_ASSIGNED', 'Somebody assigned this job at the same moment');
      else {
        if (!(error instanceof AppError)) console.error('[dispatch] try failed', String(entry.serviceRequestId), error);
        outcome = none('ERROR', error instanceof AppError ? error.message : 'Something went wrong on the server; it is tried again');
      }
    }
  }
  await DispatchAttemptModel.create({
    serviceRequestId: entry.serviceRequestId, at: now, attempt: entry.attempts, trigger: options.trigger, result: outcome.result, reason: outcome.reason,
    considered: outcome.considered, eligible: outcome.eligible, actorId: options.actor?.sub,
    ...(outcome.assignee ? { assigneeType: outcome.assignee.assigneeType, assigneeId: outcome.assignee.assigneeId, assigneeName: outcome.assignee.name } : {}),
  });

  if (outcome.result === 'ASSIGNED' || outcome.result === 'ALREADY_ASSIGNED') {
    await DispatchQueueModel.updateOne({ _id: entry._id, status: { $ne: 'DONE' } }, { $set: { status: 'DONE', closedBecause: outcome.result === 'ASSIGNED' || job?.status !== 'CANCELLED' ? 'ASSIGNED' : 'JOB_CLOSED' }, $unset: { lease: 1 } });
    return outcome;
  }

  const givenUp = outcome.result === 'TOO_LATE' || entry.attempts >= settings.maxAttempts;
  // "Assign now" on a paused job tries once and leaves it paused.
  const status: QueueStatus = entry.status === 'PAUSED' ? 'PAUSED' : givenUp ? 'EXHAUSTED' : 'WAITING';
  // Who pressed "Assign now" sees the answer at once; the others don't need a message.
  const escalate = options.trigger === 'TIMER' && !entry.escalatedAt && (givenUp || outcome.result === 'NO_BRANCH' || entry.attempts >= settings.escalateAfterAttempts);
  const saved = await DispatchQueueModel.updateOne(mine, {
    $set: { status, lastReason: outcome.reason, dueAt: nextOpenMoment(new Date(now.getTime() + settings.retryMinutes * MINUTE), settings.workingHours), ...(escalate ? { escalatedAt: now } : {}) },
    $unset: { lease: 1 },
  });
  if (escalate && saved.modifiedCount && job) {
    await notifyUsers(await officeRecipients(job.branchId), 'JOB_NOBODY_AVAILABLE', { serviceRequestId: String(job._id), number: job.number, reason: outcome.reason });
  }
  return outcome;
}

/** Works through everything that is due. Returns what happened, for the log and the tests. */
export async function runDispatchWorkerOnce(options: { owner?: string; now?: Date; limit?: number } = {}): Promise<{ tried: number; assigned: number }> {
  const owner = options.owner ?? WORKER_ID;
  const at = () => options.now ?? new Date();
  const settings = await getDispatchSettings();
  let tried = 0;
  let assigned = 0;
  if (!isOpenAt(at(), settings.workingHours)) return { tried, assigned };
  for (let i = 0; i < (options.limit ?? 50); i++) {
    const now = at();
    const claimed = await claim({ status: 'WAITING', dueAt: { $lte: now } }, owner, now);
    if (!claimed) break;
    const outcome = await runClaimed(claimed.entry, { owner, now, trigger: 'TIMER', settings });
    tried += 1;
    if (outcome.result === 'ASSIGNED') assigned += 1;
  }
  return { tried, assigned };
}

// ── What the office can do ──────────────────────────────────────────────────

async function officeEntry(serviceRequestId: string, scope: DataScope, user: AccessTokenPayload) {
  const job = await officeJob(serviceRequestId, scope, user);
  if (!isUnassigned(job)) throw new ConflictError('Somebody already has this job, or it is closed', 'JOB_NOT_WAITING');
  return { job, entry: await DispatchQueueModel.findOne({ serviceRequestId: job._id }).lean<DispatchQueueEntry>() };
}

const audit = (id: string, action: string, actor: AccessTokenPayload, reason: string) =>
  logActivity({ entityType: 'SERVICE_REQUEST', entityId: id, user: actor, action, module: 'dispatch', reason, sourceApp: 'CRM' });

export interface QueueActionResult { assigned: boolean; message: string }

/** "Assign now": the automatic choice at once, also for an old job or outside working hours. */
export async function runJobNow(serviceRequestId: string, scope: DataScope, actor: AccessTokenPayload): Promise<QueueActionResult> {
  const { job, entry } = await officeEntry(serviceRequestId, scope, actor);
  const now = new Date();
  const wasInQueue = !!entry && entry.status !== 'DONE';
  if (!wasInQueue) {
    // Not in the queue (an old job, or the settings leave it to the office): one try, then it goes back to that.
    const asked = { status: 'PAUSED' as const, because: 'ASKED' as const, waitingSince: now, dueAt: now, attempts: 0 };
    await DispatchQueueModel.updateOne({ serviceRequestId: job._id }, { $set: asked, $unset: { escalatedAt: 1, lease: 1 } }, { upsert: true });
  }
  const claimed = await claim({ serviceRequestId: job._id, status: { $ne: 'DONE' } }, WORKER_ID, now);
  if (!claimed) throw new ConflictError('The system is trying this job right now. Wait a few seconds', 'ALREADY_RUNNING');
  const outcome = await runClaimed(claimed.entry, { owner: WORKER_ID, now, trigger: 'RUN_NOW', actor, settings: await getDispatchSettings() });
  const assigned = outcome.result === 'ASSIGNED';
  if (!wasInQueue && !assigned) await closeEntry(job._id as Types.ObjectId, 'BY_HAND');
  return { assigned, message: assigned ? `${job.number}: ${outcome.reason}` : outcome.reason };
}

export async function pauseJob(serviceRequestId: string, scope: DataScope, actor: AccessTokenPayload): Promise<QueueActionResult> {
  const { job } = await officeEntry(serviceRequestId, scope, actor);
  const now = new Date();
  const paused = await DispatchQueueModel.updateOne(
    { serviceRequestId: job._id, status: { $in: ['WAITING', 'EXHAUSTED'] }, $or: [{ lease: { $exists: false } }, { 'lease.until': { $lte: now } }] },
    { $set: { status: 'PAUSED', pausedBy: actor.sub }, $unset: { lease: 1 } },
  );
  if (!paused.matchedCount) throw new ConflictError('This job is not waiting for automatic assignment, or it is being tried right now', 'NOT_WAITING');
  await audit(serviceRequestId, 'AUTO_ASSIGN_PAUSED', actor, 'Automatic assignment paused');
  return { assigned: false, message: `${job.number} waits for you now. It will not be assigned automatically` };
}

/** Starts trying again, with a fresh number of tries. */
export async function resumeJob(serviceRequestId: string, scope: DataScope, actor: AccessTokenPayload): Promise<QueueActionResult> {
  const { job } = await officeEntry(serviceRequestId, scope, actor);
  const { workingHours } = await getDispatchSettings();
  const resumed = await DispatchQueueModel.updateOne(
    { serviceRequestId: job._id, status: { $in: ['PAUSED', 'EXHAUSTED'] } },
    { $set: { status: 'WAITING', attempts: 0, dueAt: nextOpenMoment(new Date(), workingHours) }, $unset: { pausedBy: 1, escalatedAt: 1, lease: 1 } },
  );
  if (!resumed.matchedCount) throw new ConflictError('Automatic assignment is not paused for this job', 'NOT_PAUSED');
  await audit(serviceRequestId, 'AUTO_ASSIGN_RESUMED', actor, 'Automatic assignment continued');
  return { assigned: false, message: `${job.number} will be assigned automatically` };
}

// ── What the office sees ────────────────────────────────────────────────────

const LIST_LIMIT = 300;
type ListJob = QueueJob & Pick<IServiceRequest, 'customerId' | 'addressSnapshot' | 'priority' | 'subBranchId'>;

function jobScope(scope: DataScope, user: AccessTokenPayload): FilterQuery<IServiceRequest> {
  if (scope === 'ALL') return {};
  return { branchId: user.branchId ?? null, ...(scope === 'SUB_BRANCH' ? { subBranchId: user.subBranchId ?? null } : {}) };
}

export async function listQueue(params: { serviceRequestId?: string }, scope: DataScope, user: AccessTokenPayload) {
  if (params.serviceRequestId) await officeJob(params.serviceRequestId, scope, user);
  const settings = await getDispatchSettings();
  const now = new Date();
  const inScope = { status: { $in: UNASSIGNED }, ...jobScope(scope, user) };
  const entries = await DispatchQueueModel.find({ status: { $ne: 'DONE' }, ...(params.serviceRequestId ? { serviceRequestId: params.serviceRequestId } : {}) }).sort({ dueAt: 1 }).lean<DispatchQueueEntry[]>();
  const jobs = await ServiceRequestModel.find({ _id: { $in: entries.map((e) => e.serviceRequestId) }, ...inScope }).select(`${JOB_FIELDS} customerId addressSnapshot priority`).lean<ListJob[]>();
  const [customers, services, open] = await Promise.all([
    CustomerModel.find({ _id: { $in: jobs.map((j) => j.customerId) } }).select('name').lean(),
    ServiceModel.find({ _id: { $in: jobs.map((j) => j.serviceId) } }).select('name').lean(),
    params.serviceRequestId ? 0 : ServiceRequestModel.countDocuments(inScope),
  ]);
  const jobOf = new Map(jobs.map((j) => [String(j._id), j]));
  const customerName = new Map(customers.map((c) => [String(c._id), c.name]));
  const serviceName = new Map(services.map((s) => [String(s._id), s.name]));
  const items = entries.flatMap((entry) => {
    const job = jobOf.get(String(entry.serviceRequestId));
    if (!job) return [];
    return [{
      serviceRequestId: String(job._id), number: job.number, status: entry.status as Exclude<QueueStatus, 'DONE'>, jobStatus: job.status,
      dueAt: entry.dueAt, attempts: entry.attempts, maxAttempts: settings.maxAttempts,
      escalatedAt: entry.escalatedAt ?? null, lastAttemptAt: entry.lastAttemptAt ?? null, lastReason: entry.lastReason ?? null,
      waitingBecause: WAITING_REASONS[entry.because], waitingSince: entry.waitingSince,
      working: !!entry.lease && entry.lease.until > now,
      customerName: customerName.get(String(job.customerId)) ?? null, service: serviceName.get(String(job.serviceId)) ?? null,
      area: [job.addressSnapshot?.city, job.addressSnapshot?.pinCode].filter(Boolean).join(' · ') || null,
      branchId: job.branchId ? String(job.branchId) : null,
      scheduledDate: job.scheduledDate ?? null, scheduledSlot: job.scheduledSlot ?? null, priority: job.priority,
    }];
  });
  // What needs a person comes first.
  const order: Record<string, number> = { EXHAUSTED: 0, WAITING: 1, PAUSED: 2 };
  items.sort((a, b) => order[a.status] - order[b.status] || a.dueAt.getTime() - b.dueAt.getTime());
  const count = (status: QueueStatus) => items.filter((i) => i.status === status).length;
  const opens = nextOpenMoment(now, settings.workingHours);
  return {
    items: items.slice(0, LIST_LIMIT),
    summary: { waiting: count('WAITING'), paused: count('PAUSED'), needsOffice: count('EXHAUSTED'), byHand: Math.max(0, open - items.length) },
    mode: settings.mode,
    opensAt: opens.getTime() === now.getTime() ? null : opens,
  };
}

/** When each of these jobs will be assigned by itself; jobs that won't be are left out. For lists that show the countdown. */
export async function autoAssignTimes(serviceRequestIds: string[]): Promise<Map<string, Date>> {
  const entries = await DispatchQueueModel.find({ serviceRequestId: { $in: serviceRequestIds }, status: 'WAITING' }).select('serviceRequestId dueAt').lean();
  return new Map(entries.map((e) => [String(e.serviceRequestId), e.dueAt]));
}

export async function listAttempts(serviceRequestId: string, scope: DataScope, user: AccessTokenPayload) {
  await officeJob(serviceRequestId, scope, user);
  return DispatchAttemptModel.find({ serviceRequestId }).sort({ at: -1 }).limit(100).select('-actorId -__v').lean();
}
