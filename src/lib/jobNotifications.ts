import { Types } from 'mongoose';
import { AssigneeType, IServiceRequest, ServiceRequestModel } from '../modules/service-requests/serviceRequests.model';
import { EmployeeModel } from '../modules/employees/employees.model';
import { TeamModel } from '../modules/organization/organization.model';
import { UserModel } from '../modules/users/users.model';
import { trigger } from './notifications';

/** Who in the office hears about a problem with a job: its branch manager and the admins. */
export async function officeRecipients(branchId?: Types.ObjectId | null): Promise<string[]> {
  const users = await UserModel.find({
    status: 'ACTIVE',
    $or: [...(branchId ? [{ branchId, role: 'BRANCH_MANAGER' }] : []), { role: { $in: ['ADMIN', 'SUPER_ADMIN'] } }],
  }).select('_id').lean();
  return users.map((u) => u._id.toString());
}

/** The people doing the job: the technician, or the vendor's technician plus its owners and managers. */
export async function usersOnJob(job: Pick<IServiceRequest, 'assigneeType' | 'assigneeId' | 'vendorTechnicianUserId'>): Promise<string[]> {
  if (!job.assigneeId) return [];
  if (job.assigneeType === 'EMPLOYEE') {
    const employee = await EmployeeModel.findById(job.assigneeId).select('userId').lean();
    return employee?.userId ? [employee.userId.toString()] : [];
  }
  if (job.assigneeType !== 'VENDOR') return [];
  const managers = await UserModel.find({ vendorId: job.assigneeId, status: 'ACTIVE', role: { $in: ['VENDOR_OWNER', 'VENDOR_MANAGER'] } }).select('_id').lean();
  return [...new Set([...(job.vendorTechnicianUserId ? [job.vendorTechnicianUserId.toString()] : []), ...managers.map((m) => m._id.toString())])];
}

/** Push + in-app only, one after the other. Never throws. */
export async function notifyUsers(userIds: string[], triggerKey: string, variables: Record<string, unknown>): Promise<void> {
  for (const userId of userIds) await trigger(triggerKey, { recipient: { userId }, variables, channels: ['PUSH', 'IN_APP'] });
}

/**
 * "You have a new job". An employee is told on every channel. A partner
 * company's job reaches its owners, managers and technicians (only the chosen
 * technician when there is one), and a team's job everyone in it, on push and
 * in-app only, so a big company doesn't cost a message per person. Branches
 * have nobody to tell. Returns who was told.
 */
export async function notifyNewAssignee(serviceRequestId: string, assigneeType: AssigneeType, assigneeId: string, technicianUserId?: string): Promise<string[]> {
  const variables = { serviceRequestId };
  if (assigneeType === 'EMPLOYEE') {
    const employee = await EmployeeModel.findById(assigneeId).select('userId').lean();
    if (!employee?.userId) return [];
    const userId = employee.userId.toString();
    await trigger('SERVICE_REQUEST_ASSIGNED', { recipient: { userId }, variables });
    return [userId];
  }
  let who: Record<string, unknown> | null = null;
  if (assigneeType === 'VENDOR') {
    who = technicianUserId
      ? { $or: [{ _id: technicianUserId }, { vendorId: assigneeId, role: { $in: ['VENDOR_OWNER', 'VENDOR_MANAGER'] } }] }
      : { vendorId: assigneeId, role: { $in: ['VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN'] } };
  } else if (assigneeType === 'TEAM') {
    const team = await TeamModel.findById(assigneeId).select('memberIds leadId vendorIds').lean();
    if (team) {
      who = { $or: [
        { _id: { $in: [...team.memberIds, ...(team.leadId ? [team.leadId] : [])] } },
        { teamId: team._id },
        ...((team.vendorIds ?? []).length ? [{ vendorId: { $in: team.vendorIds }, role: { $in: ['VENDOR_OWNER', 'VENDOR_MANAGER'] } }] : []),
      ] };
    }
  }
  if (!who) return [];
  const userIds = (await UserModel.find({ status: 'ACTIVE', ...who }).select('_id').lean()).map((u) => u._id.toString());
  await notifyUsers(userIds, 'SERVICE_REQUEST_ASSIGNED', variables);
  return userIds;
}

/**
 * Tells whoever is doing the job — the company technician, or the vendor's
 * technician plus its owners/managers — that something happened on it
 * (customer approved the estimate, cancelled, rescheduled, paid online…).
 * Push + in-app only. Never throws; call with `void`.
 */
export async function notifyJobAssignee(
  serviceRequestId: string,
  triggerKey: string,
  variables: Record<string, unknown> = {},
  options: { exceptUserId?: string } = {}
): Promise<void> {
  try {
    const job = await ServiceRequestModel.findById(serviceRequestId)
      .select('number assigneeType assigneeId vendorTechnicianUserId')
      .lean();
    if (!job?.assigneeId) return;
    const userIds = (await usersOnJob(job)).filter((userId) => userId !== options.exceptUserId);
    await notifyUsers(userIds, triggerKey, { serviceRequestId, number: job.number, ...variables });
  } catch (error) {
    console.error(`[job-notifications] ${triggerKey} for ${serviceRequestId} failed`, error);
  }
}
