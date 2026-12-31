import mongoose, { ClientSession, Types } from 'mongoose';
import { ConflictError, ForbiddenError, ValidationError } from '../../lib/errors';
import { usersOnJob } from '../../lib/jobNotifications';
import { AccessTokenPayload } from '../../lib/jwt';
import { ServiceVisitModel } from '../field-execution/serviceVisits.model';
import { afterStatusChange, StatusChange } from './jobLifecycle';
import { OFFICE_STATUS_ROLES } from './officeRules';
import { IServiceRequest, ServiceRequestModel, ServiceRequestStatus } from './serviceRequests.model';
import { updateStatus } from './serviceRequests.service';
import { OFFICE_STEPS } from './serviceRequests.validation';

// The office marking a field step for the technician, e.g. when their phone is
// off or they rang in. It walks the same status matrix, one allowed step after
// the other, so a job can't end up anywhere the field app couldn't take it.

export type OfficeStep = (typeof OFFICE_STEPS)[number];

const STEP_LABEL: Record<OfficeStep, string> = {
  ACCEPTED: 'Accepted', EN_ROUTE: 'On the way', ARRIVED: 'Arrived', WORK_STARTED: 'Work started', ON_HOLD: 'On hold', COMPLETED: 'Work finished', CUSTOMER_UNAVAILABLE: 'Customer not available',
};

const TO_PAYMENT: ServiceRequestStatus[] = ['SERVICE_COMPLETED', 'CUSTOMER_CONFIRMATION_PENDING', 'PAYMENT_PENDING'];
type Routes = Partial<Record<ServiceRequestStatus, ServiceRequestStatus[]>>;
/** From where the job is, the steps to what the office says happened. */
const ROUTES: Record<OfficeStep, Routes> = {
  ACCEPTED: { ASSIGNED_TO_EMPLOYEE: ['ACCEPTED'], ASSIGNED_TO_VENDOR: ['ACCEPTED'], OUTSOURCED: ['ACCEPTED'] },
  EN_ROUTE: {
    ACCEPTED: ['APPOINTMENT_SCHEDULED', 'TECHNICIAN_EN_ROUTE'], CUSTOMER_UNAVAILABLE: ['APPOINTMENT_SCHEDULED', 'TECHNICIAN_EN_ROUTE'],
    APPOINTMENT_SCHEDULED: ['TECHNICIAN_EN_ROUTE'], RESCHEDULED: ['TECHNICIAN_EN_ROUTE'],
  },
  ARRIVED: { TECHNICIAN_EN_ROUTE: ['TECHNICIAN_ARRIVED'] },
  WORK_STARTED: {
    TECHNICIAN_ARRIVED: ['INSPECTION_STARTED', 'INSPECTION_COMPLETED', 'WORK_STARTED'],
    INSPECTION_STARTED: ['INSPECTION_COMPLETED', 'WORK_STARTED'], INSPECTION_COMPLETED: ['WORK_STARTED'], ESTIMATE_APPROVED: ['WORK_STARTED'],
    ON_HOLD: ['WORK_IN_PROGRESS'], PARTS_PENDING: ['WORK_IN_PROGRESS'],
  },
  ON_HOLD: { WORK_STARTED: ['WORK_IN_PROGRESS', 'ON_HOLD'], WORK_IN_PROGRESS: ['ON_HOLD'] },
  COMPLETED: {
    WORK_STARTED: ['WORK_IN_PROGRESS', ...TO_PAYMENT], WORK_IN_PROGRESS: TO_PAYMENT,
    // Finished in the app, but its last steps never arrived.
    SERVICE_COMPLETED: TO_PAYMENT.slice(1), CUSTOMER_CONFIRMATION_PENDING: TO_PAYMENT.slice(2),
  },
  CUSTOMER_UNAVAILABLE: { TECHNICIAN_ARRIVED: ['CUSTOMER_UNAVAILABLE'] },
};

function routeTo(job: Pick<IServiceRequest, 'status' | 'bookingPrice'>, to: OfficeStep): ServiceRequestStatus[] | undefined {
  // A price agreed while booking needs no inspection first, as in the field app.
  if (to === 'WORK_STARTED' && job.status === 'TECHNICIAN_ARRIVED' && job.bookingPrice && job.bookingPrice.mode !== 'ESTIMATE') return ['WORK_STARTED'];
  return ROUTES[to][job.status];
}

/** What the office can mark on a job in this state; for the menu on a job. */
export const officeStepsFrom = (job: Pick<IServiceRequest, 'status' | 'bookingPrice'>): OfficeStep[] => OFFICE_STEPS.filter((step) => routeTo(job, step));

const inWords = (status: string) => status.toLowerCase().replace(/_/g, ' ');

function assertPossible(job: IServiceRequest, to: OfficeStep): ServiceRequestStatus[] {
  const route = routeTo(job, to);
  if (route) return route;
  const possible = officeStepsFrom(job).map((step) => STEP_LABEL[step]);
  throw new ConflictError(`This job is at "${inWords(job.status)}", so it can't be marked "${STEP_LABEL[to]}". ${possible.length ? `Possible now: ${possible.join(', ')}.` : 'Nothing can be marked for the technician now.'}`, 'INVALID_TRANSITION');
}

export interface OfficeStatusInput {
  to: OfficeStep;
  reason: string;
  /** For COMPLETED: how the office knows, and what the technician says they collected (₹). The payment itself is recorded under Finance. */
  completion?: { note: string; collected?: number };
}

/** The office's word in place of the customer's OTP or signature. */
async function confirmWork(job: IServiceRequest, input: OfficeStatusInput, actor: AccessTokenPayload, session: ClientSession) {
  const last = await ServiceVisitModel.findOne({ serviceRequestId: job._id }).sort({ visitNumber: -1 }).session(session);
  const collected = input.completion?.collected;
  const note = [input.completion!.note.trim(), collected ? `Technician says ₹${collected} was collected.` : ''].filter(Boolean).join(' ');
  const proof = { completedAt: new Date(), completionProof: { type: 'OFFICE_CONFIRMED' as const, confirmedBy: new Types.ObjectId(actor.sub), note } };
  if (last && !last.completedAt) {
    last.set(proof);
    await last.save({ session });
    return;
  }
  const technicianId = job.vendorTechnicianUserId ?? (await usersOnJob(job))[0] ?? actor.sub;
  await ServiceVisitModel.create([{ serviceRequestId: job._id, visitNumber: (last?.visitNumber ?? 0) + 1, technicianId, startedAt: job.arrivedAt ?? job.workStartedAt, arrivedAt: job.arrivedAt, ...proof }], { session });
}

/** All steps are taken together or not at all. The caller has checked that this user may see the job. */
export async function officeStatus(id: string, input: OfficeStatusInput, actor: AccessTokenPayload) {
  if (!OFFICE_STATUS_ROLES.includes(actor.role)) throw new ForbiddenError('Only the office can mark a step for the technician');
  if (input.to === 'COMPLETED' && !input.completion?.note?.trim()) throw new ValidationError([{ field: 'completion.note', code: 'REQUIRED', message: 'Write how you know the work is finished' }]);

  let changes: StatusChange[] = [];
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      changes = [];
      const job = await ServiceRequestModel.findById(id).session(session).orFail();
      const route = assertPossible(job, input.to);
      if (route.includes('SERVICE_COMPLETED')) await confirmWork(job, input, actor, session);
      let from = job.status;
      for (const to of route) {
        await updateStatus(id, to, actor, { office: true, source: 'CRM', reason: input.reason }, session);
        // The customer hears about what happened, not about every step in between.
        changes.push({ serviceRequestId: id, from, to, actor, reason: input.reason, source: 'CRM', quiet: to !== route[route.length - 1] && to !== 'SERVICE_COMPLETED' });
        from = to;
      }
    });
  } finally { await session.endSession(); }

  for (const change of changes) await afterStatusChange(change);
  return ServiceRequestModel.findById(id).orFail();
}
