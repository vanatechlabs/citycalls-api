import { HappyCallModel, HappyCallOutcome, HappyCallStatus } from './happyCalls.model';
import { ReopenRecordModel } from './reopenRecords.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { updateStatus } from '../service-requests/serviceRequests.service';
import { NotFoundError, ConflictError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { trigger } from '../../lib/notifications';
import { officeRecipients } from '../../lib/jobNotifications';
import { UserModel } from '../users/users.model';
import { AccessTokenPayload } from '../../lib/jwt';

interface ReopenRequestListItem {
  id: string;
  originalServiceRequestId: string;
  requestNumber?: string;
  customerName: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reopenedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
  rejectionReason?: string;
  newServiceRequestId?: string;
}

// Cross-cutting admin/CS/Happy-Call view over every reopen, across all
// service requests — distinct from GET /service-requests/{id}/reopen-history,
// which is scoped to one request's own chain. Filterable by status so
// reviewers can pull up just the PENDING queue.
export async function listAllReopenRequests(params: { page: number; limit: number; status?: string }): Promise<{
  items: ReopenRequestListItem[];
  meta: ReturnType<typeof buildPaginationMeta>;
}> {
  const filter: Record<string, unknown> = {};
  if (params.status) filter.status = params.status;

  const skip = (params.page - 1) * params.limit;
  const [records, total] = await Promise.all([
    ReopenRecordModel.find(filter)
      .sort({ reopenedAt: -1 })
      .skip(skip)
      .limit(params.limit)
      .populate({
        path: 'requestedServiceRequestId',
        select: 'number customerId',
        populate: { path: 'customerId', select: 'name' },
      })
      .populate('reviewedBy', 'name'),
    ReopenRecordModel.countDocuments(filter),
  ]);

  const items: ReopenRequestListItem[] = records.map((r) => {
    const sr = r.requestedServiceRequestId as unknown as { _id: { toString(): string }; number?: string; customerId?: { name?: string } };
    const reviewer = r.reviewedBy as unknown as { name?: string } | undefined;
    return {
      id: r._id.toString(),
      originalServiceRequestId: sr?._id?.toString() ?? r.requestedServiceRequestId.toString(),
      requestNumber: sr?.number,
      customerName: sr?.customerId?.name ?? 'Unknown',
      reason: r.reason,
      status: r.status,
      reopenedAt: r.reopenedAt.toISOString(),
      reviewedBy: reviewer?.name,
      reviewedAt: r.reviewedAt?.toISOString(),
      rejectionReason: r.rejectionReason,
      newServiceRequestId: r.newServiceRequestId?.toString(),
    };
  });

  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

const MAX_UNREACHABLE_RETRIES = 2; // docs/06-complete-workflow-document.md Stage 10: "2 retries over 5 days before giving up"

/** The happy-call person of the job's branch (or of the whole company) with the fewest open calls. */
async function whoCalls(branchId?: unknown): Promise<string | undefined> {
  const people = await UserModel.find({ role: 'HAPPY_CALL_EXECUTIVE', status: 'ACTIVE', $or: [{ branchId: branchId ?? null }, { branchId: null }] }).select('_id').lean();
  if (!people.length) return undefined;
  const open = await HappyCallModel.aggregate<{ _id: unknown; n: number }>([{ $match: { assignedTo: { $in: people.map((p) => p._id) }, status: { $ne: 'COMPLETED' } } }, { $group: { _id: '$assignedTo', n: { $sum: 1 } } }]);
  const busy = new Map(open.map((row) => [String(row._id), row.n]));
  return people.map((p) => String(p._id)).sort((x, y) => (busy.get(x) ?? 0) - (busy.get(y) ?? 0))[0];
}

/**
 * The one happy call of a job, made when the technician finishes. It goes its
 * own way from there: the job is paid and closed whether or not anybody has called.
 */
export async function scheduleHappyCall(serviceRequestId: string, assignedTo?: string) {
  const existing = await HappyCallModel.findOne({ serviceRequestId });
  if (existing) return existing;
  const job = await ServiceRequestModel.findById(serviceRequestId).select('branchId').lean();
  const caller = assignedTo ?? await whoCalls(job?.branchId);
  const call = await HappyCallModel.findOneAndUpdate(
    { serviceRequestId },
    { $setOnInsert: { ...(caller ? { assignedTo: caller } : {}), status: 'PENDING', outcomeStatus: 'PENDING' } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );
  if (caller) await trigger('HAPPY_CALL_DUE', { recipient: { userId: caller }, variables: { serviceRequestId } });
  return call;
}

export async function submitCustomerFeedback(serviceRequestId: string, rating: number, remarks: string | undefined) {
  let happyCall = await HappyCallModel.findOne({ serviceRequestId });
  if (!happyCall) {
    happyCall = await HappyCallModel.create({ serviceRequestId });
  }
  happyCall.customerSatisfaction = rating;
  happyCall.remarks = remarks;
  await happyCall.save();
  return happyCall;
}

export async function listHappyCalls(params: { page: number; limit: number; status?: string; outcomeStatus?: string; assignedTo?: string }) {
  const filter: Record<string, unknown> = {};
  if (params.status) filter.status = params.status;
  if (params.outcomeStatus) filter.outcomeStatus = params.outcomeStatus;
  if (params.assignedTo) filter.assignedTo = params.assignedTo;

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    HappyCallModel.find(filter)
      .populate('serviceRequestId', 'number')
      .populate('assignedTo', 'name')
      .skip(skip)
      .limit(params.limit)
      .sort({ createdAt: -1 }),
    HappyCallModel.countDocuments(filter),
  ]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

export async function getHappyCall(id: string) {
  const happyCall = await HappyCallModel.findById(id).populate('serviceRequestId', 'number');
  if (!happyCall) throw new NotFoundError('Happy call not found');
  return happyCall;
}

interface OutcomeInput {
  /** What older screens send. */
  status?: HappyCallStatus;
  /** What the call really led to; wins over `status`. */
  outcomeStatus?: HappyCallOutcome;
  outcome?: string;
  customerSatisfaction?: number;
  remarks?: string;
  reopenRequested: boolean;
  escalationRequired: boolean;
  nextFollowUpDate?: Date;
  recordingUrl?: string;
}

const STATUS_OF_OUTCOME: Record<HappyCallOutcome, HappyCallStatus> = {
  PENDING: 'PENDING', SCHEDULED: 'RESCHEDULED', ATTEMPTED: 'UNREACHABLE', SUCCESSFUL: 'COMPLETED',
  UNREACHABLE: 'COMPLETED', CUSTOMER_DISSATISFIED: 'COMPLETED', FOLLOW_UP_REQUIRED: 'RESCHEDULED',
};

/** What an older record or screen meant. Also used by the migration. */
export function outcomeOfStatus(call: { status?: string; outcome?: string; reopenRequested?: boolean; escalationRequired?: boolean; customerSatisfaction?: number }): HappyCallOutcome {
  if (call.status === 'RESCHEDULED') return 'SCHEDULED';
  if (call.status === 'UNREACHABLE') return 'ATTEMPTED';
  if (call.status !== 'COMPLETED') return 'PENDING';
  if (call.outcome === GAVE_UP) return 'UNREACHABLE';
  if (call.escalationRequired || (call.customerSatisfaction ?? 5) <= 2) return 'CUSTOMER_DISSATISFIED';
  return call.reopenRequested ? 'FOLLOW_UP_REQUIRED' : 'SUCCESSFUL';
}
const GAVE_UP = 'UNREACHABLE_CLOSED_AFTER_RETRIES';

/**
 * Writes down one call. It never changes the finished job: an unhappy customer
 * raises an alarm, and another visit is a repeat job somebody books on purpose.
 */
export async function recordOutcome(id: string, input: OutcomeInput, actor: AccessTokenPayload) {
  const happyCall = await HappyCallModel.findById(id);
  if (!happyCall) throw new NotFoundError('Happy call not found');
  const before = happyCall.outcomeStatus ?? outcomeOfStatus(happyCall);
  // Older screens know only "completed"; newer ones may still call back an unhappy or unreachable customer.
  if (before === 'SUCCESSFUL' || (happyCall.status === 'COMPLETED' && !input.outcomeStatus)) {
    throw new ConflictError('This happy call has already been completed', 'HAPPY_CALL_ALREADY_COMPLETED');
  }

  let outcomeStatus = input.outcomeStatus ?? outcomeOfStatus(input);
  happyCall.outcome = input.outcome;
  if (outcomeStatus === 'ATTEMPTED') {
    happyCall.retryCount += 1;
    const gaveUp = happyCall.retryCount > MAX_UNREACHABLE_RETRIES;
    if (gaveUp) outcomeStatus = 'UNREACHABLE';
    happyCall.outcome = gaveUp ? GAVE_UP : 'UNREACHABLE';
  }
  const now = new Date();
  happyCall.outcomeStatus = outcomeStatus;
  happyCall.status = STATUS_OF_OUTCOME[outcomeStatus];
  // An older screen's "completed" stays completed there, whatever it led to.
  if (!input.outcomeStatus && input.status === 'COMPLETED') happyCall.status = 'COMPLETED';
  happyCall.callDate = now;
  happyCall.performedBy = actor.sub as never;
  happyCall.customerSatisfaction = input.customerSatisfaction ?? happyCall.customerSatisfaction;
  happyCall.remarks = input.remarks ?? happyCall.remarks;
  happyCall.reopenRequested = input.reopenRequested;
  happyCall.escalationRequired = input.escalationRequired;
  happyCall.nextFollowUpDate = input.nextFollowUpDate;
  happyCall.recordingUrl = input.recordingUrl ?? happyCall.recordingUrl;
  happyCall.attempts.push({
    at: now, by: actor.sub as never, outcomeStatus,
    ...(input.remarks ? { remarks: input.remarks } : {}),
    ...(input.customerSatisfaction ? { customerSatisfaction: input.customerSatisfaction } : {}),
    ...(input.nextFollowUpDate ? { nextFollowUpDate: input.nextFollowUpDate } : {}),
  });
  await happyCall.save();

  await logActivity({
    entityType: 'HAPPY_CALL',
    entityId: id,
    user: actor,
    action: 'OUTCOME_RECORDED',
    module: 'follow-up',
    oldValue: { outcomeStatus: before },
    newValue: { status: happyCall.status, outcomeStatus, reopenRequested: input.reopenRequested, escalationRequired: input.escalationRequired },
    reason: input.remarks,
    sourceApp: 'CRM',
  });

  const sr = await ServiceRequestModel.findById(happyCall.serviceRequestId);
  if (!sr) return happyCall;
  // Jobs that still wait for this call from before calls went their own way.
  if (sr.status === 'HAPPY_CALL_PENDING' && happyCall.status === 'COMPLETED') {
    await updateStatus(String(sr._id), 'CLOSED', actor, { reason: `Happy call completed: ${happyCall.outcome ?? 'no outcome recorded'}` });
  }
  if (input.escalationRequired || outcomeStatus === 'CUSTOMER_DISSATISFIED') {
    await ServiceRequestModel.updateOne({ _id: sr._id }, { $set: { isEscalated: true, escalationReason: `Happy call: customer not satisfied${input.remarks ? `. ${input.remarks}` : ''}` } });
    for (const userId of await officeRecipients(sr.branchId)) {
      await trigger('HAPPY_CALL_ESCALATION', { recipient: { userId }, variables: { serviceRequestId: String(sr._id), remarks: input.remarks ?? '' } });
    }
  }
  return happyCall;
}

export async function reassignHappyCall(id: string, assignedTo: string, actor: AccessTokenPayload) {
  const happyCall = await HappyCallModel.findById(id);
  if (!happyCall) throw new NotFoundError('Happy call not found');

  happyCall.assignedTo = assignedTo as never;
  await happyCall.save();

  await logActivity({ entityType: 'HAPPY_CALL', entityId: id, user: actor, action: 'REASSIGNED', module: 'follow-up' });
  return happyCall;
}
