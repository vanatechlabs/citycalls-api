import { BranchModel, SubBranchModel, TeamModel } from './organization.model';
import { NotFoundError, ConflictError } from '../../lib/errors';
import { EmployeeModel } from '../employees/employees.model';
import { UserModel } from '../users/users.model';
import { VendorModel } from '../vendors/vendors.model';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { DataScope } from '../users/users.types';
import { AccessTokenPayload } from '../../lib/jwt';

interface ListParams {
  page: number;
  limit: number;
  active?: boolean;
  q?: string;
}

// Branch/SubBranch/Team scoping is bespoke per entity (not the generic
// applyScopeFilter helper) because "my own branch/sub-branch" means filtering
// by _id here, not by a branchId/subBranchId field the way it does on
// operational records like Leads or Calls.
export async function listBranches(params: ListParams, scope: DataScope, user: AccessTokenPayload) {
  const filter: Record<string, unknown> = {};
  if (params.active !== undefined) filter.active = params.active;
  if (params.q) filter.name = { $regex: params.q, $options: 'i' };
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
  const update = slotMinutes === null ? { ...rest, $unset: { slotMinutes: 1 } } : slotMinutes === undefined ? rest : { ...rest, slotMinutes };
  const branch = await BranchModel.findByIdAndUpdate(id, update, { new: true, runValidators: true });
  if (!branch) throw new NotFoundError('Branch not found');
  return branch;
}

export async function deleteBranch(id: string) {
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
  return SubBranchModel.create(data);
}

export async function updateSubBranch(id: string, data: Record<string, unknown>) {
  const subBranch = await SubBranchModel.findByIdAndUpdate(id, data, { new: true, runValidators: true });
  if (!subBranch) throw new NotFoundError('Sub-branch not found');
  return subBranch;
}

export async function deleteSubBranch(id: string) {
  const subBranch = await SubBranchModel.findByIdAndDelete(id);
  if (!subBranch) throw new NotFoundError('Sub-branch not found');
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
async function assertTeamMembers(branchId: string, input: { leadId?: string; memberIds: string[]; vendorIds: string[] }) {
  if (input.memberIds.length) {
    const employees = await EmployeeModel.find({ userId: { $in: input.memberIds }, branchId, active: true }).select('userId').lean();
    if (employees.length !== input.memberIds.length) throw new ConflictError('Every member must be an active employee of this branch', 'TEAM_MEMBER_INVALID');
  }
  if (input.vendorIds.length) {
    const vendors = await VendorModel.countDocuments({ _id: { $in: input.vendorIds }, active: true, blacklisted: { $ne: true } });
    if (vendors !== input.vendorIds.length) throw new ConflictError('Every vendor must be active and not blacklisted', 'TEAM_VENDOR_INVALID');
  }
  if (input.leadId && !input.memberIds.includes(input.leadId)) throw new ConflictError('The team lead must be one of the members', 'TEAM_LEAD_NOT_MEMBER');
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
  await assertTeamMembers(data.branchId, { leadId: clean.leadId, memberIds, vendorIds });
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
  await assertTeamMembers(branchId, { leadId, memberIds, vendorIds });
  const update: Record<string, unknown> = { ...data, memberIds, vendorIds };
  const unset: Record<string, 1> = {};
  if (data.leadId === '') { delete update.leadId; unset.leadId = 1; }
  if (data.subBranchId === '') { delete update.subBranchId; unset.subBranchId = 1; }
  const team = await TeamModel.findByIdAndUpdate(id, { $set: update, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true, runValidators: true });
  if (!team) throw new NotFoundError('Team not found');
  await syncTeamMembership(id, memberIds, before.memberIds.map(String));
  return team;
}

export async function deleteTeam(id: string) {
  const team = await TeamModel.findByIdAndDelete(id);
  if (!team) throw new NotFoundError('Team not found');
  await syncTeamMembership(id, [], team.memberIds.map(String));
}
