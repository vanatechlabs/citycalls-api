import { PipelineStage, Types } from 'mongoose';
import { AssignmentHistoryModel } from '../service-requests/assignmentHistory.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { HappyCallModel } from '../follow-up/happyCalls.model';
import { AWAITING_ACCEPT } from '../dispatch/acceptWindow';
import { jobStatusesIn } from '../customer-profiles/requestStatus';

// How well employees, partner companies and their technicians do. This is the
// only place that adds these numbers up: the performance pages, the technician
// report, the vendor list and the assignment engine all read them from here.

export const PARTNER_KINDS = ['EMPLOYEE', 'VENDOR', 'VENDOR_TECHNICIAN'] as const;
export type PartnerKind = (typeof PARTNER_KINDS)[number];

/** Below this many finished jobs a percentage says more about luck than about work. */
export const MIN_JOBS_FOR_RATES = 5;

export interface JobFilter {
  from?: Date;
  /** Not included. */
  to?: Date;
  branchId?: string;
  serviceIds?: string[];
}

/** An average never travels without the number of jobs behind it. */
export interface Average { average: number | null; jobs: number }

export interface PartnerNumbers {
  assigned: number;
  accepted: number;
  rejected: number;
  /** Not answered in time. */
  missed: number;
  completed: number;
  /** Accepted, then handed back to the office. */
  givenUp: number;
  cancelled: number;
  cancelledByPartner: number;
  /** The office moved the job to somebody else. */
  reassigned: number;
  reopened: number;
  enoughJobs: boolean;
  acceptanceRate: number | null;
  completionRate: number | null;
  reopenRate: number | null;
  firstTimeRate: number | null;
  onTimeRate: number | null;
  onTimeJobs: number;
  /** Minutes from being given a job to accepting it. */
  responseMinutes: Average;
  /** Minutes on the road. */
  travelMinutes: Average;
  /** Minutes from arriving to finishing. */
  workMinutes: Average;
  rating: number | null;
  ratingCount: number;
  happyCalls: { successful: number; dissatisfied: number; followUp: number; unreachable: number; waiting: number };
  openJobs: number;
  lastJobAt: Date | null;
}

export const OPEN_JOB_STATUSES = [...jobStatusesIn('ASSIGNED'), ...jobStatusesIn('IN_PROGRESS')];
const DONE_JOB_STATUSES = jobStatusesIn('COMPLETED');

const HISTORY = AssignmentHistoryModel.collection.name;
const JOBS = ServiceRequestModel.collection.name;
const MINUTE = 60_000;

const round = (n: number, digits = 0) => Math.round(n * 10 ** digits) / 10 ** digits;
const rate = (part: number, whole: number) => (whole ? round(part / whole, 4) : null);

const period = ({ from, to }: JobFilter) => (from || to ? { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) } : null);
const jobMatch = (filter: JobFilter) => ({
  ...(filter.branchId ? { branchId: new Types.ObjectId(filter.branchId) } : {}),
  ...(filter.serviceIds ? { serviceId: { $in: filter.serviceIds.map((id) => new Types.ObjectId(id)) } } : {}),
});

/** Where a job, and a line of the assignment history, name the person. */
function fieldsOf(kind: PartnerKind, ids: Types.ObjectId[]) {
  if (kind === 'VENDOR_TECHNICIAN') {
    return {
      job: { vendorTechnicianUserId: { $in: ids } }, jobPerson: '$vendorTechnicianUserId',
      to: { toTechnicianUserId: { $in: ids } }, toPerson: '$toTechnicianUserId',
      from: { fromTechnicianUserId: { $in: ids } }, fromPerson: '$fromTechnicianUserId',
    };
  }
  return {
    job: { assigneeType: kind, assigneeId: { $in: ids } }, jobPerson: '$assigneeId',
    to: { toAssigneeType: kind, toAssigneeId: { $in: ids } }, toPerson: '$toAssigneeId',
    from: { fromAssigneeType: kind, fromAssigneeId: { $in: ids } }, fromPerson: '$fromAssigneeId',
  };
}

/** Keeps only history lines of jobs that pass the filter; the history itself knows neither branch nor service. */
function historyJobFilter(filter: JobFilter): (PipelineStage.Lookup | PipelineStage.Match)[] {
  const match = jobMatch(filter);
  if (!Object.keys(match).length) return [];
  return [
    { $lookup: { from: JOBS, localField: 'serviceRequestId', foreignField: '_id', as: 'job', pipeline: [{ $match: match }, { $project: { _id: 1 } }] } },
    { $match: { 'job.0': { $exists: true } } },
  ];
}

const countIf = (condition: unknown) => ({ $sum: { $cond: [condition, 1, 0] } });
/** Minutes between two moments of a job, or null (left out of averages) when one is unknown or they are the wrong way round. */
const minutesBetween = (start: unknown, end: unknown) => ({
  $cond: [{ $and: [{ $gt: [start, null] }, { $gt: [end, null] }, { $gte: [end, start] }] }, { $divide: [{ $subtract: [end, start] }, MINUTE] }, null],
});
const known = (field: string) => ({ $ne: [field, null] });

type Row = { _id: Types.ObjectId } & Record<string, number | null>;

async function given(kind: PartnerKind, ids: Types.ObjectId[], filter: JobFilter): Promise<Row[]> {
  const f = fieldsOf(kind, ids);
  const range = period(filter);
  // The history says who had a job before it moved on; the job itself covers
  // bookings from before the history named everybody.
  return ServiceRequestModel.aggregate<Row>([
    { $match: { ...f.job, ...jobMatch(filter) } },
    { $project: { person: f.jobPerson, job: '$_id', at: { $ifNull: ['$assignedAt', '$createdAt'] } } },
    ...(range ? [{ $match: { at: range } }] : []),
    {
      $unionWith: {
        coll: HISTORY,
        pipeline: [
          { $match: { ...f.to, action: { $in: ['ASSIGNED', 'REASSIGNED'] }, ...(range ? { timestamp: range } : {}) } },
          ...historyJobFilter(filter),
          { $project: { person: f.toPerson, job: '$serviceRequestId', at: '$timestamp' } },
        ],
      },
    },
    { $group: { _id: { person: '$person', job: '$job' }, at: { $max: '$at' } } },
    { $group: { _id: '$_id.person', assigned: { $sum: 1 }, lastJobAt: { $max: '$at' } } },
  ]);
}

async function answers(kind: PartnerKind, ids: Types.ObjectId[], filter: JobFilter): Promise<Row[]> {
  const f = fieldsOf(kind, ids);
  const range = period(filter);
  const gaveUp = { $or: [
    { $eq: [{ $substrCP: [{ $ifNull: ['$reason', ''] }, 0, 13] }, 'Quit approved'] },
    { $and: [{ $gt: ['$statusBefore', null] }, { $not: [{ $in: ['$statusBefore', [...AWAITING_ACCEPT]] }] }] },
  ] };
  return AssignmentHistoryModel.aggregate<Row>([
    { $match: { ...f.to, action: { $in: ['ACCEPTED', 'REJECTED', 'ESCALATED'] }, ...(range ? { timestamp: range } : {}) } },
    ...historyJobFilter(filter),
    {
      $group: {
        _id: f.toPerson,
        accepted: countIf({ $eq: ['$action', 'ACCEPTED'] }),
        missed: countIf({ $eq: ['$action', 'ESCALATED'] }),
        givenUp: countIf({ $and: [{ $eq: ['$action', 'REJECTED'] }, gaveUp] }),
        rejected: countIf({ $and: [{ $eq: ['$action', 'REJECTED'] }, { $not: [gaveUp] }] }),
      },
    },
  ]);
}

async function movedAway(kind: PartnerKind, ids: Types.ObjectId[], filter: JobFilter): Promise<Row[]> {
  const f = fieldsOf(kind, ids);
  const range = period(filter);
  return AssignmentHistoryModel.aggregate<Row>([
    // From "needs another technician" they had already lost it: that was counted as rejected, missed or given up.
    { $match: { ...f.from, action: 'REASSIGNED', statusBefore: { $ne: 'REASSIGNMENT_REQUIRED' }, ...(range ? { timestamp: range } : {}) } },
    { $match: { $expr: { $ne: [f.fromPerson, f.toPerson] } } },
    ...historyJobFilter(filter),
    { $group: { _id: f.fromPerson, reassigned: { $sum: 1 } } },
  ]);
}

async function finished(kind: PartnerKind, ids: Types.ObjectId[], filter: JobFilter): Promise<Row[]> {
  const f = fieldsOf(kind, ids);
  const range = period(filter);
  const outcome = (...values: string[]) => countIf({ $in: ['$call', values] });
  return ServiceRequestModel.aggregate<Row>([
    { $match: { ...f.job, ...jobMatch(filter), status: { $in: DONE_JOB_STATUSES } } },
    { $addFields: { doneAt: { $ifNull: ['$completedAt', { $ifNull: ['$closedAt', '$updatedAt'] }] } } },
    ...(range ? [{ $match: { doneAt: range } }] : []),
    { $lookup: { from: HappyCallModel.collection.name, localField: '_id', foreignField: 'serviceRequestId', as: 'happyCall', pipeline: [{ $project: { customerSatisfaction: 1, outcomeStatus: 1 } }] } },
    {
      $project: {
        person: f.jobPerson,
        reopened: { $eq: ['$status', 'REOPENED'] },
        repeat: { $eq: ['$isReopen', true] },
        response: minutesBetween('$assignedAt', '$acceptedAt'),
        travel: minutesBetween('$enRouteAt', '$arrivedAt'),
        work: minutesBetween({ $ifNull: ['$arrivedAt', '$workStartedAt'] }, '$completedAt'),
        timed: { $and: [{ $gt: ['$arrivedAt', null] }, { $gt: ['$slotEndAt', null] }] },
        onTime: { $and: [{ $gt: ['$arrivedAt', null] }, { $gt: ['$slotEndAt', null] }, { $lte: ['$arrivedAt', '$slotEndAt'] }] },
        rating: { $ifNull: [{ $first: '$happyCall.customerSatisfaction' }, null] },
        call: { $ifNull: [{ $first: '$happyCall.outcomeStatus' }, ''] },
      },
    },
    {
      $group: {
        _id: '$person',
        completed: { $sum: 1 },
        reopened: countIf('$reopened'),
        firstVisits: countIf({ $not: ['$repeat'] }),
        fixedFirstTime: countIf({ $and: [{ $not: ['$repeat'] }, { $not: ['$reopened'] }] }),
        onTimeJobs: countIf('$timed'),
        onTime: countIf('$onTime'),
        response: { $avg: '$response' }, responseJobs: countIf(known('$response')),
        travel: { $avg: '$travel' }, travelJobs: countIf(known('$travel')),
        work: { $avg: '$work' }, workJobs: countIf(known('$work')),
        rating: { $avg: '$rating' }, ratingCount: countIf(known('$rating')),
        successful: outcome('SUCCESSFUL'),
        dissatisfied: outcome('CUSTOMER_DISSATISFIED'),
        followUp: outcome('FOLLOW_UP_REQUIRED'),
        unreachable: outcome('UNREACHABLE'),
        waiting: outcome('PENDING', 'SCHEDULED', 'ATTEMPTED'),
      },
    },
  ]);
}

async function calledOff(kind: PartnerKind, ids: Types.ObjectId[], filter: JobFilter): Promise<Row[]> {
  const f = fieldsOf(kind, ids);
  const range = period(filter);
  return ServiceRequestModel.aggregate<Row>([
    { $match: { ...f.job, ...jobMatch(filter), status: 'CANCELLED' } },
    ...(range ? [{ $addFields: { at: { $ifNull: ['$cancelledAt', '$updatedAt'] } } }, { $match: { at: range } }] : []),
    { $group: { _id: f.jobPerson, cancelled: { $sum: 1 }, cancelledByPartner: countIf({ $eq: ['$cancelledBy', 'PARTNER'] }) } },
  ]);
}

async function openNow(kind: PartnerKind, ids: Types.ObjectId[], filter: JobFilter): Promise<Row[]> {
  const f = fieldsOf(kind, ids);
  return ServiceRequestModel.aggregate<Row>([
    { $match: { ...f.job, ...jobMatch(filter), status: { $in: OPEN_JOB_STATUSES } } },
    { $group: { _id: f.jobPerson, openJobs: { $sum: 1 } } },
  ]);
}

/** The numbers of these people, by id; everyone asked for is in the answer, with zeros when they had no work. */
export async function partnerNumbers(kind: PartnerKind, ids: string[], filter: JobFilter = {}): Promise<Map<string, PartnerNumbers>> {
  const result = new Map<string, PartnerNumbers>();
  if (!ids.length) return result;
  const objectIds = ids.map((id) => new Types.ObjectId(id));
  const parts = await Promise.all([given, answers, movedAway, finished, calledOff, openNow].map((read) => read(kind, objectIds, filter)));
  const merged = new Map<string, Record<string, number | null>>();
  for (const row of parts.flat()) {
    const { _id, ...values } = row;
    merged.set(String(_id), { ...merged.get(String(_id)), ...values });
  }
  for (const id of ids) {
    const r = merged.get(id) ?? {};
    const n = (key: string) => (r[key] as number | null | undefined) ?? 0;
    const average = (key: string, count: string): Average => ({ average: r[key] == null ? null : round(n(key)), jobs: n(count) });
    const completed = n('completed');
    const enoughJobs = completed >= MIN_JOBS_FOR_RATES;
    const orNull = (value: number | null) => (enoughJobs ? value : null);
    result.set(id, {
      assigned: n('assigned'), accepted: n('accepted'), rejected: n('rejected'), missed: n('missed'),
      completed, givenUp: n('givenUp'), cancelled: n('cancelled'), cancelledByPartner: n('cancelledByPartner'),
      reassigned: n('reassigned'), reopened: n('reopened'), enoughJobs,
      acceptanceRate: orNull(rate(n('accepted'), n('accepted') + n('rejected') + n('missed'))),
      completionRate: orNull(rate(completed, completed + n('givenUp') + n('cancelledByPartner'))),
      reopenRate: orNull(rate(n('reopened'), completed)),
      firstTimeRate: orNull(rate(n('fixedFirstTime'), n('firstVisits'))),
      onTimeRate: orNull(rate(n('onTime'), n('onTimeJobs'))),
      onTimeJobs: n('onTimeJobs'),
      responseMinutes: average('response', 'responseJobs'),
      travelMinutes: average('travel', 'travelJobs'),
      workMinutes: average('work', 'workJobs'),
      rating: r.rating == null ? null : round(n('rating'), 1),
      ratingCount: n('ratingCount'),
      happyCalls: { successful: n('successful'), dissatisfied: n('dissatisfied'), followUp: n('followUp'), unreachable: n('unreachable'), waiting: n('waiting') },
      openJobs: n('openJobs'),
      lastJobAt: (r.lastJobAt as unknown as Date | undefined) ?? null,
    });
  }
  return result;
}

const BRIEF_DAYS = 180;

/** What the assignment engine looks at: the last half year. */
export async function recentNumbers(kind: PartnerKind, ids: string[], now = new Date()): Promise<Map<string, PartnerNumbers>> {
  return partnerNumbers(kind, ids, { from: new Date(now.getTime() - BRIEF_DAYS * 86_400_000) });
}

/** Shown next to the numbers, so nobody has to guess what one counts. */
export const NUMBER_MEANINGS: { key: string; label: string; meaning: string }[] = [
  { key: 'assigned', label: 'Jobs given', meaning: 'Different jobs given to them in the period, including ones they did not keep.' },
  { key: 'accepted', label: 'Accepted', meaning: 'Times they accepted a job.' },
  { key: 'rejected', label: 'Rejected', meaning: 'Times they said no to a job before accepting it.' },
  { key: 'missed', label: 'Not answered', meaning: 'Jobs that went back to the office because nobody answered in time.' },
  { key: 'completed', label: 'Completed', meaning: 'Jobs where the work was finished in the period. A job that was reopened later still counts for the person who did it.' },
  { key: 'cancelled', label: 'Cancelled', meaning: 'Jobs cancelled while they had them. When the customer or the office cancelled, it does not lower any percentage.' },
  { key: 'reassigned', label: 'Moved to someone else', meaning: 'Jobs the office took from them and gave to another person.' },
  { key: 'reopened', label: 'Reopened', meaning: 'Finished jobs where the customer needed another visit. It counts for who did the first visit, not for who went back.' },
  { key: 'acceptanceRate', label: 'Acceptance', meaning: 'Accepted ÷ (accepted + rejected + not answered).' },
  { key: 'completionRate', label: 'Completion', meaning: 'Completed ÷ (completed + given back after accepting + cancelled because of them).' },
  { key: 'firstTimeRate', label: 'Fixed the first time', meaning: 'First visits that needed no repeat visit ÷ all completed first visits.' },
  { key: 'reopenRate', label: 'Repeat visits needed', meaning: 'Reopened ÷ completed.' },
  { key: 'onTimeRate', label: 'On time', meaning: 'Arrived before the booked time slot ended ÷ jobs where both times are known.' },
  { key: 'responseMinutes', label: 'Time to accept', meaning: 'Average time from getting the job to accepting it.' },
  { key: 'travelMinutes', label: 'Time to arrive', meaning: 'Average time from starting to travel to arriving.' },
  { key: 'workMinutes', label: 'Time to finish', meaning: 'Average time from arriving to finishing the work.' },
  { key: 'rating', label: 'Customer rating', meaning: 'Average of the 1 to 5 ratings customers gave for their completed jobs.' },
  { key: 'happyCalls', label: 'Happy calls', meaning: 'What customers said when the office called after the job.' },
  { key: 'openJobs', label: 'Open now', meaning: 'Jobs they have right now, whatever the period.' },
  { key: 'enoughJobs', label: 'Not enough jobs', meaning: `Percentages are shown only from ${MIN_JOBS_FOR_RATES} completed jobs. Averages always show how many jobs they are based on.` },
];
