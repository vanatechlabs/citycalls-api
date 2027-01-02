import { SERVICE_REQUEST_STATUSES, ServiceRequestStatus } from '../service-requests/serviceRequests.model';
import type { RegistrationStatus } from '../registrations/registration.model';

// Website / phone calls and jobs have their own status lists. This file is the
// one place that says how the two line up, for the request list, the customer
// list and for keeping a call in step with the job made from it.

export const REQUEST_GROUPS = ['UNASSIGNED', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;
export type RequestGroup = (typeof REQUEST_GROUPS)[number];

const JOB_GROUPS: Record<RequestGroup, ServiceRequestStatus[]> = {
  UNASSIGNED: ['NEW', 'NEEDS_MANUAL_BRANCH_ASSIGNMENT', 'ASSIGNED_TO_BRANCH', 'ASSIGNED_TO_SUB_BRANCH', 'REASSIGNMENT_REQUIRED'],
  ASSIGNED: ['ASSIGNED_TO_TEAM', 'ASSIGNED_TO_EMPLOYEE', 'ASSIGNED_TO_VENDOR', 'OUTSOURCED', 'ACCEPTED', 'APPOINTMENT_SCHEDULED', 'RESCHEDULED'],
  IN_PROGRESS: [
    'CUSTOMER_UNAVAILABLE', 'TECHNICIAN_EN_ROUTE', 'TECHNICIAN_ARRIVED', 'INSPECTION_STARTED', 'INSPECTION_COMPLETED',
    'ESTIMATE_PENDING', 'ESTIMATE_SHARED', 'AWAITING_CUSTOMER_APPROVAL', 'ESTIMATE_APPROVED', 'ESTIMATE_REJECTED',
    'PARTS_PENDING', 'WORK_STARTED', 'WORK_IN_PROGRESS', 'ON_HOLD',
  ],
  // REOPENED is the finished job a new visit was made from.
  COMPLETED: [
    'SERVICE_COMPLETED', 'CUSTOMER_CONFIRMATION_PENDING', 'PAYMENT_PENDING', 'PARTIALLY_PAID', 'PAID', 'FOLLOW_UP_PENDING',
    'HAPPY_CALL_PENDING', 'CLOSED', 'REOPENED',
  ],
  CANCELLED: ['CANCELLED'],
};

const GROUP_OF_JOB = new Map<string, RequestGroup>(
  Object.entries(JOB_GROUPS).flatMap(([group, statuses]) => statuses.map((status): [string, RequestGroup] => [status, group as RequestGroup])),
);

export const jobGroup = (status: string): RequestGroup => GROUP_OF_JOB.get(status) ?? 'IN_PROGRESS';
/** Statuses of a group; one we don't know yet counts as in progress, so no job drops out of the list. */
export const jobStatusesIn = (group: RequestGroup): string[] =>
  group === 'IN_PROGRESS' ? SERVICE_REQUEST_STATUSES.filter((status) => jobGroup(status) === group) : JOB_GROUPS[group];

const CALL_GROUPS: Record<RegistrationStatus, RequestGroup> = {
  NEW: 'UNASSIGNED', REOPENED: 'UNASSIGNED', ACTIVE: 'IN_PROGRESS', PENDING: 'IN_PROGRESS', CLOSED: 'COMPLETED', CANCELLED: 'CANCELLED',
};
export const callGroup = (status: RegistrationStatus): RequestGroup => CALL_GROUPS[status];
export const callStatusesIn = (group: RequestGroup) => (Object.keys(CALL_GROUPS) as RegistrationStatus[]).filter((status) => CALL_GROUPS[status] === group);

// All Bookings → Status: every booking in a call's words — New, Open,
// Pending, Part Pending, Reopen, Closed or Cancelled — jobs included.
export const CALL_STAGES = ['NEW', 'ACTIVE', 'PENDING', 'PART_PENDING', 'REOPENED', 'CLOSED', 'CANCELLED'] as const;
export type CallStage = (typeof CALL_STAGES)[number];

export const stageOfCall = (call: { status: RegistrationStatus; partPending?: boolean }): CallStage =>
  call.status === 'PENDING' && call.partPending ? 'PART_PENDING' : call.status;

/** A job as a call would say it; one nobody has taken yet is still New. */
export function stageOfJob(job: { status: string; isReopen?: boolean }): CallStage {
  const state = callStateOfJob(job);
  if (state.status === 'ACTIVE' && jobGroup(job.status) === 'UNASSIGNED') return 'NEW';
  return stageOfCall(state);
}

/** Job statuses at a stage, for a repeat visit (isReopen) or a first one. */
export const jobStatusesAtStage = (stage: CallStage, isReopen: boolean): string[] =>
  SERVICE_REQUEST_STATUSES.filter((status) => stageOfJob({ status, isReopen }) === stage);

/** Work done, money still to come in. */
export const PAYMENT_DUE_STATUSES: ServiceRequestStatus[] = ['PAYMENT_PENDING', 'PARTIALLY_PAID'];

export interface CallState {
  status: RegistrationStatus;
  partPending: boolean;
}

// Waiting on the customer rather than on us.
const WAITING: string[] = ['CUSTOMER_UNAVAILABLE', 'ON_HOLD', 'ESTIMATE_SHARED', 'AWAITING_CUSTOMER_APPROVAL', 'ESTIMATE_REJECTED'];

/** What the call should say while its job is in this state. */
export function callStateOfJob(job: { status: string; isReopen?: boolean }): CallState {
  const group = jobGroup(job.status);
  const state = (status: RegistrationStatus, partPending = false): CallState => ({ status, partPending });
  if (job.status === 'REOPENED') return state('REOPENED');
  // A repeat visit that is called off leaves the first visit's work done.
  if (group === 'CANCELLED') return state(job.isReopen ? 'CLOSED' : 'CANCELLED');
  if (group === 'COMPLETED') return state('CLOSED');
  if (job.status === 'PARTS_PENDING') return state('PENDING', true);
  if (WAITING.includes(job.status)) return state('PENDING');
  // Reopened calls keep saying so until somebody takes the new visit.
  if (job.isReopen && (group === 'UNASSIGNED' || job.status.startsWith('ASSIGNED_TO_'))) return state('REOPENED');
  return state('ACTIVE');
}

const WORDS: Partial<Record<ServiceRequestStatus, string>> = {
  NEW: 'Received',
  NEEDS_MANUAL_BRANCH_ASSIGNMENT: 'Waiting for a branch',
  ASSIGNED_TO_BRANCH: 'With the branch, no technician yet',
  ASSIGNED_TO_SUB_BRANCH: 'With the sub-branch, no technician yet',
  ASSIGNED_TO_TEAM: 'Given to a team',
  ASSIGNED_TO_EMPLOYEE: 'Given to a technician, not accepted yet',
  ASSIGNED_TO_VENDOR: 'Given to a partner, not accepted yet',
  OUTSOURCED: 'Given to an outside partner',
  REASSIGNMENT_REQUIRED: 'Needs another technician',
  ACCEPTED: 'Technician accepted',
  APPOINTMENT_SCHEDULED: 'Visit booked',
  RESCHEDULED: 'Visit moved to another time',
  CUSTOMER_UNAVAILABLE: 'Customer was not available',
  TECHNICIAN_EN_ROUTE: 'Technician on the way',
  TECHNICIAN_ARRIVED: 'Technician arrived',
  AWAITING_CUSTOMER_APPROVAL: 'Waiting for the customer to approve the estimate',
  PARTS_PENDING: 'Waiting for a spare part',
  SERVICE_COMPLETED: 'Work done',
  CUSTOMER_CONFIRMATION_PENDING: 'Work done, waiting for the customer to confirm',
  PAYMENT_PENDING: 'Work done, payment due',
  PARTIALLY_PAID: 'Partly paid',
};

/** A job status in plain words. */
export function jobStatusWords(status: string): string {
  const known = WORDS[status as ServiceRequestStatus];
  if (known) return known;
  const text = status.replace(/_/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
