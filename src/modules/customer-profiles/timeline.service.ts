import { Types } from 'mongoose';
import { logActivity } from '../../lib/auditLog';
import { NotFoundError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { ActivityLogModel, IActivityLog } from '../audit/activityLog.model';
import { CallEnquiryModel } from '../call-enquiries/callEnquiry';
import { CallModel } from '../calls/calls.model';
import { EmployeeModel } from '../employees/employees.model';
import { EnquiryModel } from '../enquiries/enquiry.model';
import { ServiceVisitModel } from '../field-execution/serviceVisits.model';
import { InvoiceModel } from '../finance/invoices.model';
import { PaymentReceiptModel } from '../finance/paymentReceipts.model';
import { HappyCallModel } from '../follow-up/happyCalls.model';
import { NotificationModel } from '../notifications/notificationTemplates.model';
import { BranchModel, SubBranchModel, TeamModel } from '../organization/organization.model';
import { RegistrationModel } from '../registrations/registration.model';
import { AssignmentHistoryModel } from '../service-requests/assignmentHistory.model';
import { AssigneeType, ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { UserModel } from '../users/users.model';
import { VendorModel } from '../vendors/vendors.model';
import { HelpNowQuickBookingModel } from '../websites/help-now/quick-bookings/helpNowQuickBooking.model';
import { CityCallsCustomerModel } from './customerProfile.model';
import { normalizePhone } from './customerProfile.sync';
import { callScopeFilter, Filter, jobScopeFilter, Viewer } from './requestAccess';
import { jobStatusWords } from './requestStatus';

// Everything that happened with one customer, newest first. Nothing is stored
// for it: each part is read from the record that already keeps it (activity
// log, assignment history, call status history, invoices, messages…).

export const TIMELINE_TYPES = [
  'BOOKING', 'CALL', 'ENQUIRY', 'STATUS', 'ASSIGNMENT', 'VISIT', 'INVOICE', 'PAYMENT', 'CANCELLATION', 'RESCHEDULE', 'REOPEN', 'RATING', 'HAPPY_CALL', 'NOTE', 'MESSAGE',
] as const;
export type TimelineType = (typeof TIMELINE_TYPES)[number];
export type TimelineSource = 'CUSTOMER_APP' | 'VENDOR_APP' | 'CRM' | 'WEBSITE' | 'SYSTEM';

export interface TimelineEvent {
  id: string;
  at: Date;
  type: TimelineType;
  title: string;
  detail?: string;
  actor: { name: string; role?: string };
  source: TimelineSource;
  requestNumber?: string;
  requestKey?: string;
}

/** While being put together: people are looked up once, at the end. */
type Draft = Omit<TimelineEvent, 'actor'> & { actor?: { name: string; role?: string }; userId?: unknown };

const NOTE_ENTITY = 'CUSTOMER_PROFILE';
const NOTE_ACTION = 'NOTE_ADDED';

const rupees = (amount: number) => `Rs ${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(amount)}`;
const dayText = (value: unknown) => {
  const date = value ? new Date(value as string) : null;
  return date && !Number.isNaN(date.getTime()) ? new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(date) : '';
};
const joined = (...parts: unknown[]) => parts.map((part) => (part ? String(part).trim() : '')).filter(Boolean).join(' · ') || undefined;
const sentence = (code: string) => {
  const text = code.replace(/_/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Which screen somebody with this role acts from. */
export function sourceOfRole(role: string | undefined, sourceApp?: string): TimelineSource {
  if (sourceApp && ['CUSTOMER_APP', 'VENDOR_APP', 'CRM', 'WEBSITE', 'SYSTEM'].includes(sourceApp)) return sourceApp as TimelineSource;
  if (!role || role === 'SYSTEM') return 'SYSTEM';
  if (role === 'CUSTOMER' || role === 'BUSINESS_CUSTOMER') return 'CUSTOMER_APP';
  return ['TECHNICIAN', 'EMPLOYEE', 'VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN'].includes(role) ? 'VENDOR_APP' : 'CRM';
}

const ACTION_WORDS: Record<string, [TimelineType, string]> = {
  CREATED: ['BOOKING', 'Booking received'],
  CANCELLED: ['CANCELLATION', 'Booking cancelled'],
  CANCELLATION_REQUESTED: ['CANCELLATION', 'Asked to cancel'],
  CANCELLATION_APPROVED: ['CANCELLATION', 'Cancellation request approved'],
  CANCELLATION_REJECTED: ['CANCELLATION', 'Cancellation request turned down'],
  REOPENED: ['REOPEN', 'Reopened, a new visit was made'],
  REOPEN_REQUESTED: ['REOPEN', 'Asked for another visit'],
  REOPEN_REJECTED: ['REOPEN', 'Request for another visit turned down'],
  QUIT_REQUESTED: ['ASSIGNMENT', 'Technician asked the office to take the job back'],
  QUIT_APPROVED: ['ASSIGNMENT', 'Office took the job back from the technician'],
  QUIT_DECLINED: ['ASSIGNMENT', 'Office kept the job with the technician'],
  TECHNICIAN_ALLOCATED: ['ASSIGNMENT', 'Partner chose who will go'],
};

export function describeActivity(log: Pick<IActivityLog, 'action' | 'newValue' | 'reason'>): { type: TimelineType; title: string; detail?: string } {
  const after = (log.newValue ?? {}) as { status?: unknown; scheduledDate?: unknown; scheduledSlot?: unknown };
  if (typeof after.status === 'string' || log.action === 'VISIT_MOVED') {
    if (after.status === 'RESCHEDULED' || log.action === 'VISIT_MOVED') return { type: 'RESCHEDULE', title: joined('Visit moved', dayText(after.scheduledDate), after.scheduledSlot)!, detail: log.reason };
    return { type: 'STATUS', title: jobStatusWords(String(after.status)), detail: log.reason };
  }
  const known = ACTION_WORDS[log.action];
  return known ? { type: known[0], title: known[1], detail: log.reason } : { type: 'STATUS', title: sentence(log.action), detail: log.reason };
}

const CHANNEL_WORDS: Record<string, string> = { WHATSAPP: 'WhatsApp message', SMS: 'SMS', EMAIL: 'Email', PUSH: 'App notification', IN_APP: 'Message in the app' };
const deliveryWords = (status: string) =>
  status === 'FAILED' ? 'could not be delivered' : status === 'SKIPPED_INTEGRATION_DISABLED' || status === 'SKIPPED' ? 'not sent, this channel is switched off' : status === 'PENDING' ? 'being sent' : 'sent';

const HAPPY_WORDS: Record<string, string> = {
  PENDING: 'Happy call planned', SCHEDULED: 'Happy call planned', ATTEMPTED: 'Happy call tried', SUCCESSFUL: 'Happy call done', COMPLETED: 'Happy call done',
  UNREACHABLE: 'Happy call: customer did not answer', RESCHEDULED: 'Happy call moved to another day',
  CUSTOMER_DISSATISFIED: 'Happy call: customer is not satisfied', FOLLOW_UP_REQUIRED: 'Happy call: needs a follow-up',
};

async function findProfile(key: string) {
  const phone = normalizePhone(key);
  const profile = await CityCallsCustomerModel.findOne({ deletedAt: null, ...(phone ? { phone } : { customerCode: key.trim().toUpperCase() }) }).lean();
  if (!profile) throw new NotFoundError('Customer not found');
  return profile;
}

type AssigneeRef = { type?: AssigneeType; id?: unknown };

async function assigneeNames(refs: AssigneeRef[]): Promise<(ref: AssigneeRef) => string> {
  const ids = (type: AssigneeType) => [...new Set(refs.filter((r) => r.type === type && r.id).map((r) => String(r.id)))];
  const [employees, vendors, teams, branches, subBranches] = await Promise.all([
    EmployeeModel.find({ _id: { $in: ids('EMPLOYEE') } }).select('userId').populate<{ userId: { name: string } | null }>('userId', 'name').lean(),
    VendorModel.find({ _id: { $in: ids('VENDOR') } }).select('companyName').lean(),
    TeamModel.find({ _id: { $in: ids('TEAM') } }).select('name').lean(),
    BranchModel.find({ _id: { $in: ids('BRANCH') } }).select('name').lean(),
    SubBranchModel.find({ _id: { $in: ids('SUB_BRANCH') } }).select('name').lean(),
  ]);
  const names = new Map<string, string>([
    ...employees.map((e): [string, string] => [String(e._id), e.userId?.name ?? 'a former employee']),
    ...vendors.map((v): [string, string] => [String(v._id), v.companyName]),
    ...[...teams, ...branches, ...subBranches].map((t): [string, string] => [String(t._id), t.name]),
  ]);
  return (ref) => names.get(String(ref.id)) ?? 'someone no longer on record';
}

export interface TimelineParams {
  before?: Date;
  limit: number;
}

export async function getTimeline(key: string, { before, limit }: TimelineParams, viewer: Viewer): Promise<TimelineEvent[]> {
  const profile = await findProfile(key);
  const [jobScope, callScope] = await Promise.all([jobScopeFilter(viewer), callScopeFilter(viewer)]);
  const jobs = jobScope
    ? await ServiceRequestModel.find({ $and: [{ customerId: { $in: profile.customerIds ?? [] } }, jobScope] }).select('number').lean()
    : [];
  const jobIds = jobs.map((job) => job._id);
  const jobOf = new Map(jobs.map((job) => [String(job._id), { requestNumber: job.number, requestKey: `job:${job._id}` }]));
  const about = (jobId: unknown) => jobOf.get(String(jobId)) ?? {};

  // Each part gives its newest few before the page's start; together they hold
  // the newest `limit` of all. The extra ones cover events of the same moment.
  const take = limit + 20;
  const older = (field: string): Filter => (before ? { [field]: { $lt: before } } : {});
  const { phone } = profile;

  const [
    activity, assignments, calls, callEnquiries, webEnquiries, helpNowEnquiries, visits, invoices, receipts, happyCalls, messages, phoneCalls, notes,
  ] = await Promise.all([
    ActivityLogModel.find({ entityType: 'SERVICE_REQUEST', entityId: { $in: jobIds }, ...older('timestamp') }).sort({ timestamp: -1 }).limit(take).lean(),
    AssignmentHistoryModel.find({ serviceRequestId: { $in: jobIds }, action: { $ne: 'ACCEPTED' }, ...older('timestamp') }).sort({ timestamp: -1 }).limit(take).lean(),
    callScope
      ? RegistrationModel.find({ $and: [{ phone }, { $or: [callScope, { serviceRequestId: { $in: jobIds } }] }] })
        .select('registrationNo source serviceName issues statusHistory whatsapp createdAt createdBy').lean()
      : [],
    CallEnquiryModel.find({ phone, ...older('createdAt') }).sort({ createdAt: -1 }).limit(take).lean(),
    EnquiryModel.find({ phone, ...older('createdAt') }).sort({ createdAt: -1 }).limit(take).lean(),
    HelpNowQuickBookingModel.find({ phone, ...older('createdAt') }).sort({ createdAt: -1 }).limit(take).lean(),
    ServiceVisitModel.find({ serviceRequestId: { $in: jobIds } }).select('serviceRequestId visitNumber technicianId arrivedAt completedAt workNotes parts createdAt').lean(),
    InvoiceModel.find({ serviceRequestId: { $in: jobIds } }).select('number serviceRequestId total status createdAt cancelledAt cancelReason').lean(),
    PaymentReceiptModel.find({ customerId: { $in: profile.customerIds ?? [] }, ...older('createdAt') }).sort({ createdAt: -1 }).limit(take).lean(),
    HappyCallModel.find({ serviceRequestId: { $in: jobIds } }).lean(),
    NotificationModel.find({ serviceRequestId: { $in: jobIds }, audience: 'CUSTOMER', ...older('createdAt') }).sort({ createdAt: -1 }).limit(take).select('serviceRequestId channel body status triggerKey createdAt').lean(),
    CallModel.find({ $or: [{ customerId: { $in: profile.customerIds ?? [] } }, { relatedServiceRequestId: { $in: jobIds } }], ...older('callDate') }).sort({ callDate: -1 }).limit(take).lean(),
    ActivityLogModel.find({ entityType: NOTE_ENTITY, entityId: profile._id, action: NOTE_ACTION, ...older('timestamp') }).sort({ timestamp: -1 }).limit(take).lean(),
  ]);
  // Who made or cancelled an invoice, and each happy call attempt, are in the activity log under their own ids.
  const papers = await ActivityLogModel.find({
    $or: [{ entityType: 'INVOICE', entityId: { $in: invoices.map((i) => i._id) } }, { entityType: 'HAPPY_CALL', entityId: { $in: happyCalls.map((h) => h._id) } }],
  }).lean();
  const nameOf = await assigneeNames(assignments.flatMap((a) => [{ type: a.fromAssigneeType, id: a.fromAssigneeId }, { type: a.toAssigneeType, id: a.toAssigneeId }]));

  const drafts: Draft[] = [];

  for (const log of activity) {
    drafts.push({
      id: `log:${log._id}`, at: log.timestamp, ...describeActivity(log), userId: log.userId, actor: { name: '', role: log.userRole },
      source: sourceOfRole(log.userRole, log.sourceApp), ...about(log.entityId),
    });
  }

  for (const row of assignments) {
    const to = nameOf({ type: row.toAssigneeType, id: row.toAssigneeId });
    const from = nameOf({ type: row.fromAssigneeType, id: row.fromAssigneeId });
    const automatic = row.method === 'RULE_ENGINE';
    const title = row.action === 'REJECTED' ? `${from} turned the job down`
      : row.action === 'ESCALATED' ? `${from} did not accept in time`
      : row.fromAssigneeId && from !== to ? `Moved from ${from} to ${to}` : `Given to ${to}`;
    drafts.push({
      id: `assign:${row._id}`, at: row.timestamp, type: 'ASSIGNMENT', title, detail: row.reason,
      ...(automatic ? { actor: { name: 'Automatic assignment' }, source: 'SYSTEM' as const } : { userId: row.actorId, actor: { name: '', role: row.actorRole }, source: sourceOfRole(row.actorRole) }),
      ...about(row.serviceRequestId),
    });
  }

  for (const call of calls) {
    const request = { requestNumber: call.registrationNo, requestKey: `registration:${call._id}` };
    const website = call.source === 'WEBSITE';
    drafts.push({
      id: `call:${call._id}`, at: call.createdAt, type: 'BOOKING', title: website ? 'Booked on the website' : 'Call added by the office',
      detail: joined(call.serviceName, (call.issues ?? []).join(', ')), actor: { name: website ? 'Customer' : call.createdBy?.name ?? 'Office' }, source: website ? 'WEBSITE' : 'CRM', ...request,
    });
    for (const [i, move] of (call.statusHistory ?? []).entries()) {
      // The first entry is the call itself; moves made by its job are in the job's own log.
      if (!move.from || move.viaJob) continue;
      drafts.push({
        id: `call:${call._id}:${i}`, at: move.at, type: move.to === 'CANCELLED' ? 'CANCELLATION' : move.to === 'REOPENED' ? 'REOPEN' : 'STATUS',
        title: `Call moved to ${move.partPending ? 'waiting for a part' : move.to.toLowerCase()}`, detail: move.note, actor: { name: move.by.name }, source: 'CRM', ...request,
      });
    }
    if (call.whatsapp) {
      drafts.push({
        id: `call-message:${call._id}`, at: call.whatsapp.at, type: 'MESSAGE', title: `WhatsApp message ${deliveryWords(call.whatsapp.status)}`, detail: 'We got your service request',
        actor: { name: 'Automatic message' }, source: 'SYSTEM', ...request,
      });
    }
  }

  for (const e of callEnquiries) {
    drafts.push({
      id: `enquiry:${e._id}`, at: e.createdAt, type: 'ENQUIRY', title: 'Phone enquiry noted', detail: joined(e.serviceName, e.source, e.remarks),
      actor: { name: e.createdBy?.name ?? 'Office' }, source: 'CRM', requestNumber: e.enquiryNo,
    });
  }
  for (const e of webEnquiries) {
    drafts.push({
      id: `web:${e._id}`, at: e.createdAt, type: 'ENQUIRY', title: e.type === 'CONTACT' ? 'Wrote on the Contact page' : 'Quick Booking on the website',
      detail: joined((e.services ?? []).join(', '), e.subject, e.message), actor: { name: 'Customer' }, source: 'WEBSITE', requestNumber: e.referenceNo,
    });
  }
  for (const e of helpNowEnquiries) {
    drafts.push({
      id: `helpnow:${e._id}`, at: e.createdAt, type: 'ENQUIRY', title: 'Quick Book on the ClapPro website', detail: joined((e.services ?? []).join(', '), e.message),
      actor: { name: 'Customer' }, source: 'WEBSITE', requestNumber: e.referenceNo,
    });
  }
  if (profile.enquiryClosed) {
    drafts.push({ id: `closed:${profile._id}`, at: profile.enquiryClosed.at, type: 'ENQUIRY', title: 'Enquiry closed', detail: profile.enquiryClosed.note, actor: { name: profile.enquiryClosed.by.name }, source: 'CRM' });
  }

  for (const visit of visits) {
    const parts = (visit.parts ?? []).map((p) => `${p.name} x ${p.qty}`).join(', ');
    drafts.push({
      id: `visit:${visit._id}`, at: visit.completedAt ?? visit.arrivedAt ?? visit.createdAt, type: 'VISIT', title: `Visit ${visit.visitNumber} ${visit.completedAt ? 'finished' : 'started'}`,
      detail: joined(visit.workNotes, parts && `Parts: ${parts}`), userId: visit.technicianId, source: 'VENDOR_APP', ...about(visit.serviceRequestId),
    });
  }

  for (const invoice of invoices) {
    const logs = papers.filter((log) => String(log.entityId) === String(invoice._id));
    const by = (match: (action: string) => boolean) => {
      const log = logs.find((l) => match(l.action));
      return log ? { userId: log.userId, actor: { name: '', role: log.userRole }, source: sourceOfRole(log.userRole) } : { source: 'SYSTEM' as const };
    };
    drafts.push({ id: `invoice:${invoice._id}`, at: invoice.createdAt, type: 'INVOICE', title: `Invoice ${invoice.number} for ${rupees(invoice.total)}`, ...by((a) => a.startsWith('CREATED')), ...about(invoice.serviceRequestId) });
    if (invoice.cancelledAt) {
      drafts.push({ id: `invoice-cancelled:${invoice._id}`, at: invoice.cancelledAt, type: 'INVOICE', title: `Invoice ${invoice.number} cancelled`, detail: invoice.cancelReason, ...by((a) => a === 'CANCELLED'), ...about(invoice.serviceRequestId) });
    }
  }
  const jobOfInvoice = new Map(invoices.map((i) => [String(i._id), i.serviceRequestId]));
  for (const receipt of receipts) {
    // Money on a job this person may not open stays out as well.
    if (!jobOfInvoice.has(String(receipt.invoiceId))) continue;
    drafts.push({
      id: `payment:${receipt._id}`, at: receipt.createdAt, type: 'PAYMENT', title: `${rupees(receipt.amount)} received`, detail: joined(sentence(receipt.method), `Receipt ${receipt.number}`),
      userId: receipt.collectedBy, source: receipt.method === 'GATEWAY' ? 'CUSTOMER_APP' : 'CRM', ...about(jobOfInvoice.get(String(receipt.invoiceId))),
    });
  }

  for (const happy of happyCalls) {
    const attempts = papers.filter((log) => String(log.entityId) === String(happy._id));
    for (const log of attempts) {
      const after = (log.newValue ?? {}) as { status?: string; outcomeStatus?: string; remarks?: string };
      const outcome = after.outcomeStatus ?? after.status;
      drafts.push({
        id: `happy:${log._id}`, at: log.timestamp, type: 'HAPPY_CALL', title: log.action === 'REASSIGNED' ? 'Happy call given to someone else' : (outcome && HAPPY_WORDS[outcome]) || sentence(log.action), detail: joined(log.reason, after.remarks),
        userId: log.userId, actor: { name: '', role: log.userRole }, source: sourceOfRole(log.userRole), ...about(happy.serviceRequestId),
      });
    }
    if (!attempts.length && happy.callDate) {
      const outcome = (happy as { outcomeStatus?: string }).outcomeStatus ?? happy.status;
      drafts.push({ id: `happy:${happy._id}`, at: happy.callDate, type: 'HAPPY_CALL', title: HAPPY_WORDS[outcome] ?? 'Happy call', detail: happy.remarks, userId: happy.performedBy, source: 'CRM', ...about(happy.serviceRequestId) });
    }
    if (happy.customerSatisfaction) {
      const byCustomer = !happy.performedBy;
      drafts.push({
        id: `rating:${happy._id}`, at: happy.callDate ?? happy.updatedAt, type: 'RATING', title: `Rated ${happy.customerSatisfaction} out of 5`, detail: byCustomer ? happy.remarks : undefined,
        ...(byCustomer ? { actor: { name: 'Customer' }, source: 'CUSTOMER_APP' as const } : { userId: happy.performedBy, source: 'CRM' as const }), ...about(happy.serviceRequestId),
      });
    }
  }

  for (const message of messages) {
    drafts.push({
      id: `message:${message._id}`, at: message.createdAt, type: 'MESSAGE', title: `${CHANNEL_WORDS[message.channel] ?? 'Message'} ${deliveryWords(message.status)}`, detail: message.body,
      actor: { name: 'Automatic message' }, source: 'SYSTEM', ...about(message.serviceRequestId),
    });
  }
  for (const call of phoneCalls) {
    drafts.push({
      id: `phone:${call._id}`, at: call.callDate, type: 'CALL', title: call.direction === 'INCOMING' ? 'Customer called' : 'Office called the customer', detail: joined(call.outcome && sentence(call.outcome), call.notes),
      userId: call.createdBy, source: 'CRM', ...about(call.relatedServiceRequestId),
    });
  }
  for (const note of notes) {
    const request = (note.newValue ?? {}) as { requestKey?: string; requestNumber?: string };
    drafts.push({
      id: `note:${note._id}`, at: note.timestamp, type: 'NOTE', title: 'Note', detail: note.reason, userId: note.userId, actor: { name: '', role: note.userRole }, source: 'CRM',
      requestNumber: request.requestNumber, requestKey: request.requestKey,
    });
  }

  const ordered = drafts.filter((d) => d.at && (!before || new Date(d.at) < before)).sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime() || b.id.localeCompare(a.id));
  // The next page starts before this one's last moment, so everything of that
  // same moment belongs to this page.
  let end = Math.min(limit, ordered.length);
  while (end > 0 && end < ordered.length && new Date(ordered[end].at).getTime() === new Date(ordered[end - 1].at).getTime()) end++;
  const page = ordered.slice(0, end);

  const userIds = [...new Set(page.map((d) => d.userId).filter(Boolean).map(String))].filter((id) => Types.ObjectId.isValid(id));
  const users = new Map((await UserModel.find({ _id: { $in: userIds } }).select('name role').lean()).map((u) => [String(u._id), u]));
  return page.map(({ userId, actor, ...event }): TimelineEvent => {
    const user = userId ? users.get(String(userId)) : undefined;
    const role = actor?.role && actor.role !== 'SYSTEM' ? actor.role : user?.role;
    return { ...event, actor: { name: user?.name ?? (actor?.name || (event.source === 'CUSTOMER_APP' ? 'Customer' : 'System')), ...(role ? { role } : {}) } };
  });
}

/**
 * A note for colleagues. It is written to the activity log under the customer,
 * not under the job: the job's log is also what the customer sees in the app.
 */
export async function addNote(key: string, input: { note: string; request?: { key: string; number: string } }, actor: AccessTokenPayload): Promise<void> {
  const profile = await findProfile(key);
  await logActivity({
    entityType: NOTE_ENTITY, entityId: String(profile._id), user: actor, action: NOTE_ACTION, module: 'customer-profiles', reason: input.note,
    ...(input.request ? { newValue: { requestKey: input.request.key, requestNumber: input.request.number } } : {}),
  });
}
