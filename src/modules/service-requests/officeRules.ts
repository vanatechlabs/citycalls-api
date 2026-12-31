import { assertValidTransition } from '../../lib/statusEngine';
import { Role } from '../users/users.types';
import { ServiceRequestStatus } from './serviceRequests.model';

/** Who may speak for the technician and move a visit; managers see only their own branch, by their data scope. */
export const OFFICE_STATUS_ROLES: Role[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATIONS_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER', 'SUB_BRANCH_ADMIN', 'CALL_EXECUTIVE', 'CUSTOMER_SUPPORT_EXECUTIVE'];

/** A visit agreed with the customer: a new time is a step of its own. */
const VISIT_AGREED: ServiceRequestStatus[] = ['APPOINTMENT_SCHEDULED', 'CUSTOMER_UNAVAILABLE'];
/** Nobody has set off yet. Only the time changes, so choosing or keeping the technician goes on undisturbed. */
const BEFORE_VISIT: ServiceRequestStatus[] = [
  'NEW', 'NEEDS_MANUAL_BRANCH_ASSIGNMENT', 'ASSIGNED_TO_BRANCH', 'ASSIGNED_TO_SUB_BRANCH', 'ASSIGNED_TO_TEAM', 'ASSIGNED_TO_EMPLOYEE', 'ASSIGNED_TO_VENDOR', 'OUTSOURCED',
  'REASSIGNMENT_REQUIRED', 'ACCEPTED', 'RESCHEDULED',
];

/** The status a job has after its visit is moved. Throws when this person can't move it now. */
export function statusAfterMove(status: ServiceRequestStatus, role: Role): ServiceRequestStatus {
  if (OFFICE_STATUS_ROLES.includes(role)) {
    if (VISIT_AGREED.includes(status)) return 'RESCHEDULED';
    if (BEFORE_VISIT.includes(status)) return status;
  }
  assertValidTransition('SERVICE_REQUEST', status, 'RESCHEDULED', role);
  return 'RESCHEDULED';
}
