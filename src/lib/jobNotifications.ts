import { ServiceRequestModel } from '../modules/service-requests/serviceRequests.model';
import { EmployeeModel } from '../modules/employees/employees.model';
import { UserModel } from '../modules/users/users.model';
import { trigger } from './notifications';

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

    const userIds = new Set<string>();
    if (job.assigneeType === 'EMPLOYEE') {
      const employee = await EmployeeModel.findById(job.assigneeId).select('userId').lean();
      if (employee?.userId) userIds.add(employee.userId.toString());
    } else if (job.assigneeType === 'VENDOR') {
      if (job.vendorTechnicianUserId) userIds.add(job.vendorTechnicianUserId.toString());
      const managers = await UserModel.find({
        vendorId: job.assigneeId,
        status: 'ACTIVE',
        role: { $in: ['VENDOR_OWNER', 'VENDOR_MANAGER'] },
      }).select('_id').lean();
      managers.forEach((m) => userIds.add(m._id.toString()));
    }
    if (options.exceptUserId) userIds.delete(options.exceptUserId);

    for (const userId of userIds) {
      await trigger(triggerKey, {
        recipient: { userId },
        variables: { serviceRequestId, number: job.number, ...variables },
        channels: ['PUSH', 'IN_APP'],
      });
    }
  } catch (error) {
    console.error(`[job-notifications] ${triggerKey} for ${serviceRequestId} failed`, error);
  }
}
