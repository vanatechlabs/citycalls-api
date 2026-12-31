import { BranchModel, SubBranchModel, TeamModel } from './organization.model';
import { NotFoundError, ConflictError, ForbiddenError, ValidationError } from '../../lib/errors';
import { EmployeeModel } from '../employees/employees.model';
import { UserModel } from '../users/users.model';
import { VendorModel } from '../vendors/vendors.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { DataScope } from '../users/users.types';
import { AccessTokenPayload } from '../../lib/jwt';

interface ListParams {
  page: number;
  limit: number;
  active?: boolean;
  q?: string;
}

// ─── Keeping branch, sub-branch, team and people consistent ─────────────────

/** A branch manager changes only their own branch, a sub-branch admin only their own sub-branch. */
export function assertOrgAccess(scope: DataScope, user: AccessTokenPayload, target: { branchId?: unknown; subBranchId?: unknown }): void {
  if (scope === 'ALL') return;
  const own = (value: unknown, mine?: string) => !!mine && String(value ?? '') === mine;
  if (scope === 'BRANCH' && own(target.branchId, user.branchId)) return;
  if (scope === 'SUB_BRANCH' && own(target.subBranchId, user.subBranchId)) return;
  throw new ForbiddenError(scope === 'SUB_BRANCH' ? 'You can only change your own sub-branch' : 'You can only change your own branch');
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Refuses with a list of what still hangs on it, so staff know what to move first. */
function refuseWhileUsed(what: string, action: string, uses: [number, string, string?][], code: string): void {
  const left = uses.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many));
  if (left.length) throw new ConflictError(`${what} still has ${left.join(' and ')}. Move them first, then ${action}.`, code);
}

export interface Placement { branchId: string; subBranchId?: string; teamId?: string }

/**
 * Checks that a person's branch, sub-branch and team belong together.
 * `before` is where they are now: a place that was switched off since then
 * doesn't block saving something else about them.
 */
export async function assertPlacement(place: Placement, before: Partial<Placement> = {}): Promise<void> {
  const fail = (field: string, message: string) => { throw new ValidationError([{ field, code: 'WRONG_PLACE', message }]); };
  const [branch, subBranch, team] = await Promise.all([
    BranchModel.findById(place.branchId).select('active name').lean(),
    place.subBranchId ? SubBranchModel.findById(place.subBranchId).select('active branchId').lean() : null,
    place.teamId ? TeamModel.findById(place.teamId).select('active branchId').lean() : null,
  ]);
  if (!branch) fail('branchId', 'This branch no longer exists. Pick another one.');
  if (branch!.active === false && before.branchId !== place.branchId) fail('branchId', `The branch "${branch!.name}" is switched off. Pick another one.`);
  if (place.subBranchId) {
    if (!subBranch || String(subBranch.branchId) !== place.branchId) fail('subBranchId', 'This sub-branch belongs to another branch.');
    if (subBranch!.active === false && before.subBranchId !== place.subBranchId) fail('subBranchId', 'This sub-branch is switched off. Pick another one.');
  }
  if (place.teamId) {
    if (!team || String(team.branchId) !== place.branchId) fail('teamId', 'This team belongs to another branch.');
    if (team!.active === false && before.teamId !== place.teamId) fail('teamId', 'This team is switched off. Pick another one.');
  }
}

/** Puts a person in one team (or none) and takes them out of any other, on every record that says so. */
export async function setUserTeam(userId: string, teamId?: string): Promise<void> {
  await TeamModel.updateMany({ leadId: userId, ...(teamId ? { _id: { $ne: teamId } } : {}) }, { $unset: { leadId: 1 } });
  await TeamModel.updateMany({ memberIds: userId, ...(teamId ? { _id: { $ne: teamId } } : {}) }, { $pull: { memberIds: userId } });
  if (teamId) await TeamModel.updateOne({ _id: teamId }, { $addToSet: { memberIds: userId } });
  const change = teamId ? { $set: { teamId } } : { $unset: { teamId: 1 } };
  await Promise.all([EmployeeModel.updateOne({ userId }, change), UserModel.updateOne({ _id: userId }, change)]);
}

// Branch/SubBranch/Team scoping is bespoke per entity (not the generic
// applyScopeFilter helper) because "my own branch/sub-branch" means filtering
// by _id here, not by a branchId/subBranchId field the way it does on
// operational records like Leads or Calls.
export async function listBranches(params: ListParams, scope: DataScope, user: AccessTokenPayload) {
  const filter: Record<string, unknown> = {};
  if (params.active !== undefined) filter.active = params.active;
  if (params.q) filter.name = { $regex: params.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  if ((scope === 'BRANCH' || scope === 'SUB_BRANCH') && user.branchId) filter._id = user.branchId;

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    BranchModel.find(filter).skip(skip).limit(params.limit).sort({ createdAt: -1 }),
    BranchModel.countDocuments(filter),
  ]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

export async function getBranch(id: string) {
  const branch = await BranchModel.findById(id);
  if (!branch) throw new NotFoundError('Branch not found');
  return branch;
}

export async function createBranch(data: Record<string, unknown>) {
  const { slotMinutes, ...rest } = data;
  return BranchModel.create(slotMinutes == null ? rest : { ...rest, slotMinutes });
}

export async function updateBranch(id: string, data: Record<string, unknown>) {
  // slotMinutes: null switches the branch back to the Masters slot list.
  const { slotMinutes, ...rest } = data;
  if (data.active === false && await BranchModel.exists({ _id: id, active: { $ne: false } })) {
    const [employees, teams, subBranches] = await Promise.all([
      EmployeeModel.countDocuments({ branchId: id, active: true }),
      TeamModel.countDocuments({ branchId: id, active: true }),
      SubBranchModel.countDocuments({ branchId: id, active: true }),
    ]);
    refuseWhileUsed('This branch', 'switch it off', [[employees, 'active employee'], [teams, 'active team'], [subBranches, 'active sub-branch', 'active sub-branches']], 'BRANCH_IN_USE');
  }
  const update = slotMinutes === null ? { ...rest, $unset: { slotMinutes: 1 } } : slotMinutes === undefined ? rest : { ...rest, slotMinutes };
  const branch = await BranchModel.findByIdAndUpdate(id, update, { new: true, runValidators: true });
  if (!branch) throw new NotFoundError('Branch not found');
  return branch;
}

export async function deleteBranch(id: string) {
  const [people, teams, subBranches, jobs] = await Promise.all([
    EmployeeModel.countDocuments({ branchId: id }),
    TeamModel.countDocuments({ branchId: id }),
    SubBranchModel.countDocuments({ branchId: id }),
    ServiceRequestModel.countDocuments({ branchId: id }),
  ]);
  if (jobs) throw new ConflictError(`This branch has ${plural(jobs, 'job')} in its history, so it can't be deleted. Switch it off instead.`, 'BRANCH_IN_USE');
  refuseWhileUsed('This branch', 'delete it', [[people, 'employee'], [teams, 'team'], [subBranches, 'sub-branch', 'sub-branches']], 'BRANCH_IN_USE');
  const branch = await BranchModel.findByIdAndDelete(id);
  if (!branch) throw new NotFoundError('Branch not found');
}

export async function listSubBranches(branchId: string | undefined, params: ListParams, scope: DataScope, user: AccessTokenPayload) {
  const filter: Record<string, unknown> = {};
  if (branchId) filter.branchId = branchId;
  if (params.active !== undefined) filter.active = params.active;
  // A scoped caller's own branch/sub-branch always wins over the client-
  // supplied branchId filter above — never let a narrower-scoped user widen
  // their view by passing a different branchId.
  if (scope === 'BRANCH' && user.branchId) filter.branchId = user.branchId;
  if (scope === 'SUB_BRANCH' && user.subBranchId) filter._id = user.subBranchId;

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    SubBranchModel.find(filter).skip(skip).limit(params.limit).sort({ createdAt: -1 }),
    SubBranchModel.countDocuments(filter),
  ]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

export async function createSubBranch(data: Record<string, unknown>) {
  await assertPlacement({ branchId: String(data.branchId) });
  return SubBranchModel.create(data);
}

const peopleOfSubBranch = (id: string) => Promise.all([
  EmployeeModel.countDocuments({ subBranchId: id, active: true }),
  TeamModel.countDocuments({ subBranchId: id, active: true }),
]);

export async function updateSubBranch(id: string, data: Record<string, unknown>) {
  const before = await SubBranchModel.findById(id).lean();
  if (!before) throw new NotFoundError('Sub-branch not found');
  const moves = data.branchId !== undefined && String(data.branchId) !== String(before.branchId);
  if (moves) await assertPlacement({ branchId: String(data.branchId) });
  if (moves || (data.active === false && before.active !== false)) {
    // Its people and teams would be left under a branch they don't belong to.
    const [employees, teams] = await peopleOfSubBranch(id);
    refuseWhileUsed('This sub-branch', moves ? 'move it to another branch' : 'switch it off', [[employees, 'active employee'], [teams, 'active team']], 'SUB_BRANCH_IN_USE');
  }
  const subBranch = await SubBranchModel.findByIdAndUpdate(id, data, { new: true, runValidators: true });
  if (!subBranch) throw new NotFoundError('Sub-branch not found');
  return subBranch;
}

export async function deleteSubBranch(id: string) {
  const [employees, teams, jobs] = await Promise.all([
    EmployeeModel.countDocuments({ subBranchId: id }),
    TeamModel.countDocuments({ subBranchId: id }),
    ServiceRequestModel.countDocuments({ subBranchId: id }),
  ]);
  if (jobs) throw new ConflictError(`This sub-branch has ${plural(jobs, 'job')} in its history, so it can't be deleted. Switch it off instead.`, 'SUB_BRANCH_IN_USE');
  refuseWhileUsed('This sub-branch', 'delete it', [[employees, 'employee'], [teams, 'team']], 'SUB_BRANCH_IN_USE');
  const subBranch = await SubBranchModel.findByIdAndDelete(id);
  if (!subBranch) throw new NotFoundError('Sub-branch not found');
}

export async function getSubBranch(id: string) {
  const subBranch = await SubBranchModel.findById(id).lean();
  if (!subBranch) throw new NotFoundError('Sub-branch not found');
  return subBranch;
}

export async function getTeam(id: string) {
  const team = await TeamModel.findById(id).lean();
  if (!team) throw new NotFoundError('Team not found');
  return team;
}

export async function listTeams(branchId: string | undefined, params: ListParams, scope: DataScope, user: AccessTokenPayload) {
  const filter: Record<string, unknown> = {};
  if (branchId) filter.branchId = branchId;
  if (params.active !== undefined) filter.active = params.active;
  if (scope === 'BRANCH' && user.branchId) filter.branchId = user.branchId;
  if (scope === 'SUB_BRANCH' && user.subBranchId) filter.subBranchId = user.subBranchId;

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    TeamModel.find(filter).skip(skip).limit(params.limit).sort({ createdAt: -1 }),
    TeamModel.countDocuments(filter),
  ]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

interface TeamInput {
  branchId?: string;
  subBranchId?: string;
  leadId?: string;
  memberIds?: string[];
  vendorIds?: string[];
  [key: string]: unknown;
}

const uniq = (ids: string[] = []) => [...new Set(ids.map(String))];

// Members are employees' user ids from the team's own branch; vendors are any
// active, non-blacklisted partner company. The lead must be one of the members.
// `added` = who joins now: somebody already in the team who was switched off
// since must not block renaming it or taking them out.
async function assertTeamMembers(branchId: string, input: { leadId?: string; memberIds: string[]; vendorIds: string[] }, added = { memberIds: input.memberIds, vendorIds: input.vendorIds }) {
  if (added.memberIds.length) {
    const employees = await EmployeeModel.find({ userId: { $in: added.memberIds }, branchId, active: true }).select('userId').lean();
    if (employees.length !== added.memberIds.length) throw new ConflictError('Every member must be an active employee of this branch', 'TEAM_MEMBER_INVALID');
  }
  if (added.vendorIds.length) {
    const vendors = await VendorModel.countDocuments({ _id: { $in: added.vendorIds }, active: true, blacklisted: { $ne: true } });
    if (vendors !== added.vendorIds.length) throw new ConflictError('Every vendor must be active and not blacklisted', 'TEAM_VENDOR_INVALID');
  }
  if (input.leadId && !input.memberIds.includes(input.leadId)) throw new ConflictError('The team lead must be one of the members', 'TEAM_LEAD_NOT_MEMBER');
}

/** One person, one team: their alerts and what they may see follow it. */
async function assertNotInOtherTeam(memberIds: string[], teamId?: string) {
  if (!memberIds.length) return;
  const other = await TeamModel.findOne({ memberIds: { $in: memberIds }, active: true, ...(teamId ? { _id: { $ne: teamId } } : {}) }).select('name memberIds').lean();
  if (!other) return;
  const shared = other.memberIds.map(String).find((m) => memberIds.includes(m));
  const person = await UserModel.findById(shared).select('name').lean();
  throw new ConflictError(`${person?.name ?? 'One of the members'} is already in the team "${other.name}". Take them out of that team first.`, 'TEAM_MEMBER_ELSEWHERE');
}

// Employee.teamId / User.teamId drive TEAM data scope and team job alerts, so
// they follow the member list: joined members point here, removed ones clear.
async function syncTeamMembership(teamId: string, memberIds: string[], previous: string[] = []) {
  const removed = previous.filter((id) => !memberIds.includes(id));
  if (memberIds.length) {
    await EmployeeModel.updateMany({ userId: { $in: memberIds } }, { $set: { teamId } });
    await UserModel.updateMany({ _id: { $in: memberIds } }, { $set: { teamId } });
  }
  if (removed.length) {
    await EmployeeModel.updateMany({ userId: { $in: removed }, teamId }, { $unset: { teamId: 1 } });
    await UserModel.updateMany({ _id: { $in: removed }, teamId }, { $unset: { teamId: 1 } });
  }
}

export async function createTeam(data: TeamInput) {
  const memberIds = uniq(data.memberIds);
  const vendorIds = uniq(data.vendorIds);
  if (!data.branchId) throw new ConflictError('Choose a branch for the team');
  const clean = { ...data, leadId: data.leadId || undefined, subBranchId: data.subBranchId || undefined };
  await assertPlacement({ branchId: data.branchId, subBranchId: clean.subBranchId });
  await assertTeamMembers(data.branchId, { leadId: clean.leadId, memberIds, vendorIds });
  await assertNotInOtherTeam(memberIds);
  const team = await TeamModel.create({ ...clean, memberIds, vendorIds });
  await syncTeamMembership(team.id, memberIds);
  return team;
}

export async function updateTeam(id: string, data: TeamInput) {
  const before = await TeamModel.findById(id).lean();
  if (!before) throw new NotFoundError('Team not found');
  const memberIds = data.memberIds ? uniq(data.memberIds) : before.memberIds.map(String);
  const vendorIds = data.vendorIds ? uniq(data.vendorIds) : (before.vendorIds ?? []).map(String);
  const leadId = data.leadId !== undefined ? data.leadId || undefined : before.leadId?.toString();
  const branchId = data.branchId ?? before.branchId.toString();
  const movesBranch = branchId !== before.branchId.toString();
  // A sub-branch of the old branch can't come along to the new one.
  const subBranchId = data.subBranchId !== undefined ? data.subBranchId || undefined : movesBranch ? undefined : before.subBranchId?.toString();
  await assertPlacement({ branchId, subBranchId }, { branchId: before.branchId.toString(), subBranchId: before.subBranchId?.toString() });
  if (data.active === false && before.active !== false && memberIds.length) {
    throw new ConflictError(`This team still has ${plural(memberIds.length, 'member')}. Take them out or move them to another team first, then switch it off.`, 'TEAM_HAS_MEMBERS');
  }
  const previous = before.memberIds.map(String);
  const joining = memberIds.filter((m) => !previous.includes(m));
  await assertTeamMembers(branchId, { leadId, memberIds, vendorIds }, {
    memberIds: movesBranch ? memberIds : joining,
    vendorIds: vendorIds.filter((v) => !(before.vendorIds ?? []).map(String).includes(v)),
  });
  await assertNotInOtherTeam(joining, id);
  const update: Record<string, unknown> = { ...data, memberIds, vendorIds };
  const unset: Record<string, 1> = {};
  if (movesBranch && data.subBranchId === undefined && before.subBranchId) unset.subBranchId = 1;
  if (data.leadId === '') { delete update.leadId; unset.leadId = 1; }
  if (data.subBranchId === '') { delete update.subBranchId; unset.subBranchId = 1; }
  const team = await TeamModel.findByIdAndUpdate(id, { $set: update, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true, runValidators: true });
  if (!team) throw new NotFoundError('Team not found');
  await syncTeamMembership(id, memberIds, previous);
  return team;
}

export async function deleteTeam(id: string) {
  const jobs = await ServiceRequestModel.countDocuments({ assigneeType: 'TEAM', assigneeId: id });
  if (jobs) throw new ConflictError(`This team has ${plural(jobs, 'job')} in its history, so it can't be deleted. Switch it off instead.`, 'TEAM_IN_USE');
  const team = await TeamModel.findByIdAndDelete(id);
  if (!team) throw new NotFoundError('Team not found');
  await syncTeamMembership(id, [], team.memberIds.map(String));
}
