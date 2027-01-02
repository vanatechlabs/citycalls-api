import mongoose, { ClientSession, Types } from 'mongoose';
import { AppError, ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors';
import { addressPoint } from '../../lib/geoDistance';
import { AccessTokenPayload } from '../../lib/jwt';
import { notifyNewAssignee, notifyUsers, usersOnJob } from '../../lib/jobNotifications';
import { trigger } from '../../lib/notifications';
import { isFieldRole } from '../../lib/ownFieldScope';
import { assertValidTransition, getAllowedTransitions } from '../../lib/statusEngine';
import { emitGateAccessChanged, emitServiceRequestAssigned } from '../../realtime';
import { assertSlotAvailable } from '../appointment-slots/appointmentSlots.service';
import { followJobStatusSafely } from '../customer-profiles/callBridge.service';
import { EmployeeModel } from '../employees/employees.model';
import { BranchModel, SubBranchModel, TeamModel } from '../organization/organization.model';
import { AssignmentHistoryModel, AssignmentMethod, AssignmentMode, AssignmentNotice } from '../service-requests/assignmentHistory.model';
import { AssigneeType, IServiceRequest, ServiceRequestModel, ServiceRequestStatus } from '../service-requests/serviceRequests.model';
import { DataScope } from '../users/users.types';
import { acceptDueFor, AWAITING_ACCEPT } from './acceptWindow';
import { Check, checkPerson, loadJobContext, loadPeople, rankCandidates, recheckLoad, validId } from './candidates';
import { getDispatchSettings, ruleFor } from './dispatchSettings';
import { AssigneeLockModel, DispatchQueueModel } from './dispatchQueue.model';
import { Blocker, evaluate, IneligibleAssigneeError, isEligible, onlySoft, OVERRIDE_ROLES } from './eligibility';

// Giving a job to somebody. Every way of doing that ends in assignJob():
// assign, reassign, the Dispatch Board, repeat visits and the automatic queue.

export const ASSIGNEE_TYPE_TO_STATUS: Record<AssigneeType, ServiceRequestStatus> = {
  BRANCH: 'ASSIGNED_TO_BRANCH',
  SUB_BRANCH: 'ASSIGNED_TO_SUB_BRANCH',
  TEAM: 'ASSIGNED_TO_TEAM',
  EMPLOYEE: 'ASSIGNED_TO_EMPLOYEE',
  VENDOR: 'ASSIGNED_TO_VENDOR',
  OUTSOURCED_PARTNER: 'OUTSOURCED',
};

/** May send people of any branch and move a job at any time. */
const COMPANY_WIDE_ROLES = ['SUPER_ADMIN', 'ADMIN'];
/** May take a job back from whoever has it, answered or not. */
const TAKE_BACK_ROLES = ['SUPER_ADMIN', 'ADMIN', 'BRANCH_MANAGER'];

export interface AssignInput {
  assigneeType: AssigneeType;
  assigneeId: string;
  method: AssignmentMethod;
  reason?: string;
  /** One technician of the company, when assigneeType is VENDOR. */
  technicianUserId?: string;
  /** Send them although something soft speaks against it; needs a reason and one of OVERRIDE_ROLES. */
  override?: boolean;
  /** Picked from the "can do this job" list. */
  recommended?: boolean;
}

export interface DispatchLocation { branchId?: string; subBranchId?: string }

interface AssignOptions {
  /** Take it from whoever has it now, if needed. Without it only an open job, or one step down the line, is accepted. */
  takeBack?: boolean;
  /** The system following a rule (a repeat visit goes back to the same person): whose turn it is matters, the user's role doesn't. */
  asSystem?: boolean;
  /** Refuse when the job is no longer in this status (the automatic queue: somebody was faster). */
  expectStatus?: ServiceRequestStatus[];
}

// ── May this user do it? ────────────────────────────────────────────────────

function outOfScope(message: string, field: string, detail: string) {
  return new AppError(403, message, [{ field, code: 'ASSIGNMENT_OUT_OF_SCOPE', message: detail }]);
}

// docs/05-user-roles-and-permissions.md §6: only Super Admin/Admin may assign
// outside their own branch.
async function assertMayAssign(sr: Pick<IServiceRequest, 'branchId'>, input: AssignInput, actor: AccessTokenPayload): Promise<void> {
  // Technician-role staff given All Bookings / Dispatch Board work it company-wide, as the menu's scope is.
  if (COMPANY_WIDE_ROLES.includes(actor.role) || actor.officeAssigner) return;
  // Vendor owners hold serviceRequests.assign for their own technicians only (vendorAllocation.service.ts).
  if (isFieldRole(actor.role)) throw new ForbiddenError('Only the office can assign jobs');
  if (sr.branchId && String(sr.branchId) !== actor.branchId) throw outOfScope('You can only assign Service Requests within your own branch', 'general', 'Service Request is outside your branch');
  if (input.assigneeType === 'EMPLOYEE' && !await EmployeeModel.exists({ _id: input.assigneeId, branchId: actor.branchId ?? null })) {
    throw outOfScope('You can only assign to employees within your own branch', 'assigneeId', 'Employee is outside your branch');
  }
  if (input.assigneeType === 'TEAM' && !await TeamModel.exists({ _id: input.assigneeId, branchId: actor.branchId ?? null })) {
    throw outOfScope('You can only assign to teams within your own branch', 'assigneeId', 'Team is outside your branch');
  }
}

/** The branch and sub-branch the job will belong to. */
async function resolveLocation(sr: IServiceRequest, input: AssignInput, wanted: DispatchLocation, actor: AccessTokenPayload): Promise<DispatchLocation> {
  const own = sr.branchId ? String(sr.branchId) : undefined;
  let branchId = wanted.branchId ?? own;
  let subBranchId = wanted.subBranchId;
  if (input.assigneeType === 'BRANCH') branchId = input.assigneeId;
  if (input.assigneeType === 'SUB_BRANCH') {
    const sub = await SubBranchModel.findOne({ _id: input.assigneeId, active: true }).select('branchId').lean();
    if (!sub) throw new ConflictError('Choose an active sub-branch within the branch');
    branchId ??= String(sub.branchId);
    subBranchId = input.assigneeId;
  }
  if (input.assigneeType === 'EMPLOYEE' && !branchId) branchId = String((await EmployeeModel.findById(input.assigneeId).select('branchId').lean())?.branchId ?? '') || undefined;
  if (input.assigneeType === 'TEAM') {
    const team = await TeamModel.findOne({ _id: input.assigneeId, active: true }).select('branchId subBranchId').lean();
    if (!team || (branchId && String(team.branchId) !== branchId) || (subBranchId && String(team.subBranchId ?? '') !== subBranchId)) throw new ConflictError('Choose an active team in the selected branch');
    branchId ??= String(team.branchId);
    subBranchId = team.subBranchId ? String(team.subBranchId) : undefined;
  }
  if (!branchId) return {};
  const companyWide = COMPANY_WIDE_ROLES.includes(actor.role) || actor.officeAssigner === true;
  if ((own && own !== branchId && input.assigneeType !== 'BRANCH') || (!companyWide && branchId !== actor.branchId)) {
    throw new ForbiddenError('Choose a branch within your dispatch scope');
  }
  if (branchId !== own && !await BranchModel.exists({ _id: branchId, active: true })) throw new NotFoundError('Active branch not found');
  if (subBranchId && !await SubBranchModel.exists({ _id: subBranchId, branchId, active: true })) throw new ConflictError('Choose an active sub-branch within the branch');
  if (subBranchId && input.assigneeType === 'EMPLOYEE' && !await EmployeeModel.exists({ _id: input.assigneeId, subBranchId })) throw new ConflictError('Choose an active employee in the selected branch');
  return { branchId, ...(subBranchId ? { subBranchId } : {}) };
}

/** Walks the status matrix to the new assignee; throws where a step isn't allowed. */
function assertPath(from: ServiceRequestStatus, target: ServiceRequestStatus, actor: AccessTokenPayload, options: { hasBranch: boolean; subBranchId?: string; takeBack: boolean; asSystem: boolean }) {
  const step = (to: ServiceRequestStatus, system = options.asSystem) => { assertValidTransition('SERVICE_REQUEST', current, to, actor.role, { system }); current = to; };
  const direct = (to: string) => getAllowedTransitions('SERVICE_REQUEST', current).includes(to);
  let current = from;
  if ((current === 'NEW' || current === 'NEEDS_MANUAL_BRANCH_ASSIGNMENT') && target !== 'ASSIGNED_TO_BRANCH' && options.hasBranch) step('ASSIGNED_TO_BRANCH');
  else if (options.takeBack && (!direct(target) || current === target)) step('REASSIGNMENT_REQUIRED', TAKE_BACK_ROLES.includes(actor.role));
  if (options.takeBack && options.subBranchId && current !== 'ASSIGNED_TO_SUB_BRANCH' && target !== 'ASSIGNED_TO_SUB_BRANCH' && direct('ASSIGNED_TO_SUB_BRANCH')) step('ASSIGNED_TO_SUB_BRANCH');
  step(target);
}

// ── Can this person do it? ──────────────────────────────────────────────────

const mayOverride = (input: Pick<AssignInput, 'override' | 'reason'>, actor: AccessTokenPayload) => input.override === true && OVERRIDE_ROLES.includes(actor.role);

/** Throws unless there is nothing against them, or only soft points somebody with the right accepts, with a reason. Returns what was overlooked. */
function settleBlockers(name: string, blockers: Blocker[], input: AssignInput, actor: AccessTokenPayload): Blocker[] {
  if (!blockers.length) return [];
  if (!onlySoft(blockers) || !mayOverride(input, actor)) throw new IneligibleAssigneeError(name, blockers, { assigneeType: input.assigneeType, assigneeId: input.assigneeId });
  if (!input.reason?.trim()) throw new ConflictError('Write why you are sending them anyway', 'OVERRIDE_REASON_REQUIRED');
  return blockers;
}

/** A team is a group: it is refused only when it has people and none of them may ever do this work. */
async function assertTeamCanDoIt(sr: IServiceRequest, teamId: string, branchId?: string) {
  const team = await TeamModel.findById(teamId).select('name memberIds vendorIds').lean();
  if (!team) throw new ConflictError('Choose an active team in the selected branch');
  const members = await EmployeeModel.find({ active: true, $or: [{ teamId: team._id }, { userId: { $in: team.memberIds } }] }).select('_id').lean();
  if (!members.length && !team.vendorIds?.length) return;
  const [ctx, { weights }] = await Promise.all([loadJobContext(sr.toObject(), { branchId }), getDispatchSettings()]);
  const { facts } = await loadPeople(ctx, { only: { employeeIds: members.map((m) => String(m._id)), vendorIds: (team.vendorIds ?? []).map(String) } });
  const checked = facts.map((person) => evaluate(ctx.facts, person, weights));
  if (checked.some((c) => c.blockers.every((b) => !b.hard))) return;
  const blockers = checked.flatMap((c) => c.blockers.filter((b) => b.hard).map((b) => ({ ...b, message: `${c.name}: ${b.message}` })));
  throw new IneligibleAssigneeError(team.name, blockers, { assigneeType: 'TEAM', assigneeId: teamId });
}

// ── The change itself ───────────────────────────────────────────────────────

const JOB_CHANGED = 'Assignment changed. Refresh and try again';

async function lockPerson(check: Check, session: ClientSession) {
  await AssigneeLockModel.updateOne({ _id: lockKey(check) }, { $inc: { n: 1 } }, { session });
}
const lockKey = ({ person }: Check) => `${person.partnerType}:${person.partnerType === 'VENDOR_TECHNICIAN' ? person.technicianUserId : person.assigneeId}`;

export async function assignJob(id: string, input: AssignInput, actor: AccessTokenPayload, wanted: DispatchLocation = {}, options: AssignOptions = {}) {
  const sr = validId(id) ? await ServiceRequestModel.findById(id).select('+gateAccess') : null;
  if (!sr) throw new NotFoundError('Service request not found');
  if (options.expectStatus && !options.expectStatus.includes(sr.status)) throw new ConflictError(JOB_CHANGED, 'JOB_CHANGED');
  if (!validId(input.assigneeId) || (input.technicianUserId && !validId(input.technicianUserId))) throw new NotFoundError('Assignee not found');
  const automatic = input.method === 'RULE_ENGINE';
  const toStatus = ASSIGNEE_TYPE_TO_STATUS[input.assigneeType];
  const technicianUserId = input.assigneeType === 'VENDOR' ? input.technicianUserId : undefined;

  if (!options.asSystem) await assertMayAssign(sr, input, actor);
  const location = await resolveLocation(sr, input, wanted, options.asSystem ? { ...actor, role: 'SUPER_ADMIN' } : actor);
  // Staff assigning as the office (All Bookings / Dispatch Board access) walk the
  // assignment steps as the office does; the history still records their own role.
  const pathActor = actor.officeAssigner && !COMPANY_WIDE_ROLES.includes(actor.role) ? { ...actor, role: 'ADMIN' as const } : actor;
  assertPath(sr.status, toStatus, pathActor, { hasBranch: !!location.branchId, subBranchId: location.subBranchId, takeBack: options.takeBack === true, asSystem: options.asSystem === true });

  let check: Check | undefined;
  let overlooked: Blocker[] = [];
  if (input.assigneeType === 'EMPLOYEE' || input.assigneeType === 'VENDOR') {
    check = await checkPerson(sr.toObject(), { assigneeType: input.assigneeType, assigneeId: input.assigneeId, technicianUserId }, { branchId: location.branchId });
    overlooked = settleBlockers(check.candidate.name, check.candidate.blockers, input, actor);
    await AssigneeLockModel.updateOne({ _id: lockKey(check) }, { $setOnInsert: { n: 0 } }, { upsert: true })
      .catch((error: { code?: number }) => { if (error.code !== 11000) throw error; });
  } else if (input.assigneeType === 'TEAM') {
    await assertTeamCanDoIt(sr, input.assigneeId, location.branchId);
  }

  const settings = await getDispatchSettings();
  const now = new Date();
  const waitsForAnswer = (AWAITING_ACCEPT as readonly string[]).includes(toStatus);
  const before = { status: sr.status, assigneeType: sr.assigneeType, assigneeId: sr.assigneeId, vendorTechnicianUserId: sr.vendorTechnicianUserId };
  const mode: AssignmentMode = automatic ? 'AUTOMATIC' : overlooked.length ? 'OVERRIDE' : input.recommended ? 'RECOMMENDED' : 'MANUAL';
  const set = {
    assigneeType: input.assigneeType,
    assigneeId: new Types.ObjectId(input.assigneeId),
    status: toStatus,
    assignedAt: now,
    ...(location.branchId ? { branchId: location.branchId } : {}),
    ...(location.subBranchId ? { subBranchId: location.subBranchId } : {}),
    ...(technicianUserId ? { vendorTechnicianUserId: technicianUserId } : {}),
    ...(waitsForAnswer ? { acceptDueAt: acceptDueFor(sr, settings.workingHours, now) } : {}),
  };
  // A new assignee starts afresh: nothing of the previous person's visit, and
  // any "please take this job back" from them, is carried over.
  const unset = Object.fromEntries([
    'gateAccess', 'gateArrival', 'quitRequest', 'lastLocation', 'acceptedAt', 'enRouteAt', 'arrivedAt', 'workStartedAt',
    ...(technicianUserId ? [] : ['vendorTechnicianUserId']),
    ...(waitsForAnswer ? [] : ['acceptDueAt']),
    ...(options.takeBack && !location.subBranchId ? ['subBranchId'] : []),
  ].map((field) => [field, 1]));
  const historyId = new Types.ObjectId();
  const history = {
    _id: historyId,
    serviceRequestId: sr._id,
    fromAssigneeType: before.assigneeType, fromAssigneeId: before.assigneeId, fromTechnicianUserId: before.vendorTechnicianUserId,
    toAssigneeType: input.assigneeType, toAssigneeId: input.assigneeId, toTechnicianUserId: technicianUserId,
    action: before.assigneeType ? 'REASSIGNED' as const : 'ASSIGNED' as const,
    reason: input.reason, actorId: actor.sub, actorRole: actor.role, method: input.method, mode, timestamp: now,
    statusBefore: before.status, statusAfter: toStatus,
    ...(overlooked.length ? { overriddenBlockers: overlooked.map(({ code, message }) => ({ code, message })) } : {}),
  };

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      if (check) {
        await lockPerson(check, session);
        const again = await recheckLoad(check, session);
        const known = new Set(overlooked.map((b) => b.code));
        const fresh = again.blockers.filter((b) => !known.has(b.code));
        if (fresh.length) throw new IneligibleAssigneeError(again.name, again.blockers, { assigneeType: input.assigneeType, assigneeId: input.assigneeId });
      }
      if (location.branchId && !sr.branchId && sr.scheduledDate && sr.scheduledSlot) {
        await assertSlotAvailable(location.branchId, sr.scheduledDate, sr.scheduledSlot, sr.id, session);
      }
      const result = await ServiceRequestModel.updateOne({ _id: sr._id, updatedAt: sr.updatedAt, status: before.status }, { $set: set, $unset: unset }, { session });
      if (!result.matchedCount) throw new ConflictError(JOB_CHANGED, 'JOB_CHANGED');
      await AssignmentHistoryModel.create([history], { session });
      // Whoever gave it out, the automatic queue is done with this job.
      if (input.assigneeType !== 'BRANCH' && input.assigneeType !== 'SUB_BRANCH') {
        await DispatchQueueModel.updateOne({ serviceRequestId: sr._id }, { $set: { status: 'DONE', closedBecause: 'ASSIGNED' }, $unset: { lease: 1, escalatedAt: 1 } }, { session });
      }
    });
  } finally { await session.endSession(); }

  void followJobStatusSafely(id);
  emitServiceRequestAssigned(id, { serviceRequestId: id, assigneeType: input.assigneeType, assigneeId: input.assigneeId });
  await tellEveryone(sr, before, input, technicianUserId, historyId);
  return ServiceRequestModel.findById(id).orFail();
}

/** New technician, previous technician and customer; what was sent is kept on the history line. */
async function tellEveryone(sr: IServiceRequest, before: Pick<IServiceRequest, 'status' | 'assigneeType' | 'assigneeId' | 'vendorTechnicianUserId'>, input: AssignInput, technicianUserId: string | undefined, historyId: Types.ObjectId) {
  const id = String(sr._id);
  const notified: AssignmentNotice[] = [];
  // The customer hears once a real person (technician or partner) has it.
  if (input.assigneeType === 'EMPLOYEE' || input.assigneeType === 'VENDOR') {
    void trigger('SERVICE_REQUEST_TECHNICIAN_ASSIGNED', { recipient: { customerId: String(sr.customerId) }, variables: { serviceRequestId: id, number: sr.number } });
    notified.push({ to: 'CUSTOMER', trigger: 'SERVICE_REQUEST_TECHNICIAN_ASSIGNED' });
  }
  const told = await notifyNewAssignee(id, input.assigneeType, input.assigneeId, technicianUserId);
  notified.push(...told.map((userId): AssignmentNotice => ({ to: 'NEW_ASSIGNEE', userId: new Types.ObjectId(userId), trigger: 'SERVICE_REQUEST_ASSIGNED' })));

  // From "needs another technician" they had already lost it and know.
  if (before.assigneeType && before.status !== 'REASSIGNMENT_REQUIRED') {
    const previous = (await usersOnJob(before)).filter((userId) => !told.includes(userId));
    await notifyUsers(previous, 'JOB_QUIT_APPROVED', { serviceRequestId: id, number: sr.number, note: 'It has been given to someone else.' });
    notified.push(...previous.map((userId): AssignmentNotice => ({ to: 'PREVIOUS_ASSIGNEE', userId: new Types.ObjectId(userId), trigger: 'JOB_QUIT_APPROVED' })));
  }
  // A Mygate invite names one visitor: it has to be shared again for the new one.
  if (sr.gateAccess) {
    emitGateAccessChanged(id);
    void trigger('GATE_INVITE_CLEARED', { recipient: { customerId: String(sr.customerId) }, variables: { serviceRequestId: id, number: sr.number } });
  }
  await AssignmentHistoryModel.updateOne({ _id: historyId }, { $set: { notified } }).catch((error) => console.error('[dispatch] could not note who was told', error));
}

/** Gives the job to somebody else, whoever has it now. */
export const reassignJob = (id: string, input: AssignInput, actor: AccessTokenPayload, wanted: DispatchLocation = {}) => assignJob(id, input, actor, wanted, { takeBack: true });

// ── Recommendations ─────────────────────────────────────────────────────────

async function assigneeName(job: Pick<IServiceRequest, 'assigneeType' | 'assigneeId'>) {
  const { resolveAssigneeNames } = await import('../service-requests/serviceRequests.service');
  if (!job.assigneeType || !job.assigneeId) return null;
  return (await resolveAssigneeNames([{ assigneeType: job.assigneeType, assigneeId: job.assigneeId }])).get(`${job.assigneeType}:${String(job.assigneeId)}`) ?? null;
}

/** The job if this office user may see it; field users never get a list of other people. */
export async function officeJob(id: string, scope: DataScope, user: AccessTokenPayload): Promise<IServiceRequest> {
  if (isFieldRole(user.role) && !user.officeAssigner) throw new ForbiddenError('Only the office can assign jobs');
  const job = validId(id) ? await ServiceRequestModel.findById(id).lean<IServiceRequest>() : null;
  if (!job) throw new NotFoundError('Service request not found');
  const { assertOwnServiceRequestAccess } = await import('../service-requests/serviceRequests.service');
  await assertOwnServiceRequestAccess(job, scope, user);
  return job;
}

export async function getRecommendations(id: string, params: { includeIneligible?: boolean; branchId?: string }, scope: DataScope, user: AccessTokenPayload) {
  const job = await officeJob(id, scope, user);
  const branchId = job.branchId ? String(job.branchId) : params.branchId ?? (scope === 'BRANCH' || scope === 'SUB_BRANCH' ? user.branchId : undefined);
  const [{ ctx, candidates }, settings, name] = await Promise.all([rankCandidates(job, { branchId, technicians: true }), getDispatchSettings(), assigneeName(job)]);
  const { facts } = ctx;
  const point = addressPoint(job.addressSnapshot);
  const rule = ruleFor(settings, facts);
  return {
    job: {
      id, number: job.number, status: job.status, service: ctx.serviceName,
      businessCategory: facts.businessCategory,
      businessCategoryLabel: facts.businessCategory ? facts.categoryLabels.get(facts.businessCategory) ?? facts.businessCategory : null,
      requiredSkills: facts.requiredSkills.map((key) => facts.skillLabels.get(key) ?? key),
      pincode: facts.pincode ?? null,
      scheduledDate: job.scheduledDate ?? null, scheduledSlot: job.scheduledSlot ?? null,
      branchId: branchId ?? null,
      hasMapPin: !!point && job.addressSnapshot.geoAccuracy !== 'APPROXIMATE',
      isReopen: job.isReopen === true,
      assignee: job.assigneeType && job.assigneeId ? { type: job.assigneeType, id: String(job.assigneeId), name } : null,
    },
    eligible: candidates.filter(isEligible),
    ineligible: params.includeIneligible ? candidates.filter((c) => !isEligible(c)) : [],
    notes: [
      ...(!branchId ? ['No branch covers this address yet. Choose a branch to see its employees.'] : []),
      ...(!facts.businessCategory ? ['This service has no category any more, so nobody could be ruled out by the kind of work they do.'] : []),
      ...(ctx.unknownSkills.length ? [`The service asks for "${ctx.unknownSkills.join('", "')}", which is not in the Skill Master, so it was not checked.`] : []),
      ...(!point ? ['This address has no map pin, so distance is not used.'] : job.addressSnapshot.geoAccuracy === 'APPROXIMATE' ? ['Only the area of this address is known, so distances are rough.'] : []),
    ],
    settings: { mode: rule.mode, delayMinutes: rule.delayMinutes, weights: settings.weights, canOverride: OVERRIDE_ROLES.includes(user.role) },
  };
}
