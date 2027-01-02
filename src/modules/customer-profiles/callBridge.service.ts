import mongoose, { Types } from 'mongoose';
import { ActorSnapshot, resolveActor } from '../../lib/actor';
import { logActivity } from '../../lib/auditLog';
import { ConflictError, NotFoundError } from '../../lib/errors';
import { indiaDay } from '../../lib/indiaDate';
import { AccessTokenPayload } from '../../lib/jwt';
import { getAppointmentSlots } from '../appointment-slots/appointmentSlots.service';
import { ServiceModel } from '../catalog/catalog.model';
import { findCustomersByMobile, findOrCreateCustomerByMobile } from '../customers/customers.service';
import { ReopenRecordModel } from '../follow-up/reopenRecords.model';
import { IRegistration, RegistrationModel, RegistrationPayment } from '../registrations/registration.model';
import { BranchModel } from '../organization/organization.model';
import { IServiceRequest, ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { createServiceRequest, quoteBooking } from '../service-requests/serviceRequests.service';
import { sameLabel } from '../time-slots/slotTime';
import { UserModel } from '../users/users.model';
import { settleOpenRequest } from './cancellationRequests.service';
import { CityCallsCustomerModel, CustomerProfilesMetaModel } from './customerProfile.model';
import { normalizePhone } from './customerProfile.sync';
import { callStateOfJob, jobStatusWords } from './requestStatus';

// A website or phone call (registration) becomes a job (service request) that
// a technician can be given. The call stays where it is, linked to its job,
// and from then on says whatever the job says.

type Call = Pick<IRegistration,
  'registrationNo' | 'source' | 'fullName' | 'email' | 'phone' | 'address' | 'pincode' | 'city' | 'state' | 'instructions' | 'serviceName' | 'serviceCategory'
  | 'brand' | 'modelNumber' | 'applianceType' | 'capacity' | 'issues' | 'issueDescription' | 'photos' | 'preferredDate' | 'timeSlot' | 'status' | 'partPending'
  | 'extraDetails' | 'payment' | 'serviceRequestId' | 'catalogServiceId'> & { _id: Types.ObjectId };

const isDuplicateKeyError = (error: unknown) => (error as { code?: number } | null)?.code === 11000;

async function findCall(id: string): Promise<Call> {
  const call = Types.ObjectId.isValid(id) ? await RegistrationModel.findById(id).lean<Call>() : null;
  if (!call) throw new NotFoundError('Call not found');
  return call;
}

// ── Which catalogue service is this call about? ────────────────────────────

export interface ServiceSuggestion {
  serviceId: string;
  name: string;
  // Picked before for the same service text, or only the same name.
  from: 'REMEMBERED' | 'NAME_MATCH';
}

/**
 * Website calls carry the service as text. The answer given the last time the
 * same text was turned into a job is remembered on that call, so there is no
 * second list of mappings to keep up.
 */
export async function suggestService(call: Pick<Call, 'serviceName' | 'serviceCategory'>): Promise<ServiceSuggestion | null> {
  const remembered = await RegistrationModel.findOne({
    serviceCategory: call.serviceCategory ?? null, serviceName: call.serviceName, catalogServiceId: { $exists: true },
  }).sort({ updatedAt: -1 }).select('catalogServiceId').lean();
  if (remembered?.catalogServiceId) {
    const service = await ServiceModel.findOne({ _id: remembered.catalogServiceId, active: true }).select('name').lean();
    if (service) return { serviceId: String(service._id), name: service.name, from: 'REMEMBERED' };
  }
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(service|services|repair)\b/g, '').replace(/\s+/g, ' ').trim();
  const wanted = plain(call.serviceName);
  if (!wanted) return null;
  const services = await ServiceModel.find({ active: true }).select('name').lean();
  const match = services.find((s) => s.name.toLowerCase().trim() === call.serviceName.toLowerCase().trim()) ?? services.find((s) => plain(s.name) === wanted);
  return match ? { serviceId: String(match._id), name: match.name, from: 'NAME_MATCH' } : null;
}

// ── Turning a call into a job ──────────────────────────────────────────────

export interface JobAddress { line1: string; line2?: string; landmark?: string; city: string; state: string; pinCode: string }

export interface ConvertInput {
  serviceId: string;
  scheduledDate?: Date;
  scheduledSlot?: string;
  address?: JobAddress;
  rememberService?: boolean;
  // For services sold in sizes or by the hour (2 BHK, 3 hours…).
  optionKey?: string;
  hours?: number;
  helpers?: number;
  quantity?: number;
}

const addressOfCall = (call: Call): JobAddress => ({ line1: call.address, city: call.city, state: call.state, pinCode: call.pincode });

// What the technician should read: everything the customer told the website.
function notesOfCall(call: Call, scheduleNote?: string): string {
  const appliance = [call.brand, call.applianceType, call.capacity, call.modelNumber].filter(Boolean).join(', ');
  return [
    call.issueDescription,
    call.instructions && `Instructions: ${call.instructions}`,
    appliance && `Appliance: ${appliance}`,
    ...(call.extraDetails ?? []).map((d) => `${d.label}: ${d.value}`),
    scheduleNote,
  ].filter(Boolean).join('\n').slice(0, 2000);
}

/**
 * The visit time the customer asked for on the website, if the branch can
 * still keep it. If not, the job is made without a time and the wish goes in
 * the notes: a job at an impossible hour helps nobody.
 */
async function scheduleOfCall(call: Call, input: ConvertInput, pinCode: string): Promise<{ scheduledDate?: Date; scheduledSlot?: string; note?: string }> {
  if (input.scheduledDate || input.scheduledSlot) return { scheduledDate: input.scheduledDate, scheduledSlot: input.scheduledSlot };
  if (!call.preferredDate || !call.timeSlot) return {};
  const { branch } = await quoteBooking(input.serviceId, { addressSnapshot: { pinCode }, ...priceChoice(input) }, false);
  const wish = { scheduledDate: call.preferredDate, scheduledSlot: call.timeSlot };
  if (indiaDay(call.preferredDate) >= indiaDay(new Date())) {
    if (!branch) return wish;
    const { slots } = await getAppointmentSlots(String(branch._id), call.preferredDate, { serviceId: input.serviceId, pincode: pinCode, registrationId: String(call._id), reasons: true });
    const slot = slots.find((s) => sameLabel(s.label) === sameLabel(call.timeSlot!));
    if (slot?.available) return { scheduledDate: call.preferredDate, scheduledSlot: slot.label };
  }
  const day = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(call.preferredDate);
  return { note: `Customer asked for ${day}, ${call.timeSlot}. That time is not available, please agree a new one.` };
}

const priceChoice = ({ optionKey, hours, helpers, quantity }: ConvertInput) => ({ optionKey, hours, helpers, quantity });

/** The job already made from this call, if any. */
async function jobOfCall(call: Pick<Call, '_id' | 'serviceRequestId'>) {
  return (await ServiceRequestModel.findOne({ registrationId: call._id })) ?? (call.serviceRequestId ? ServiceRequestModel.findById(call.serviceRequestId) : null);
}

/** Money already paid on the website, in the shape the job and its invoice understand. */
function prepaymentOf(payment?: RegistrationPayment): IServiceRequest['prepayment'] | undefined {
  if (payment?.mode !== 'ONLINE' || payment.status !== 'PAID' || !payment.paymentId || !payment.orderId) return undefined;
  return { provider: 'RAZORPAY', orderId: payment.orderId, paymentId: payment.paymentId, amount: payment.amount, paidAt: payment.paidAt ?? new Date() };
}

/** Puts a website payment on the call's job, so the customer is not asked to pay again. Safe to repeat. */
export async function carryPaymentToJob(registrationId: string): Promise<void> {
  const call = await RegistrationModel.findById(registrationId).select('payment').lean();
  const prepayment = prepaymentOf(call?.payment);
  if (!prepayment) return;
  await ServiceRequestModel.updateOne({ registrationId, 'prepayment.paymentId': { $exists: false } }, { $set: { prepayment, paymentMode: 'ONLINE' } });
}

export interface ConvertResult {
  job: IServiceRequest;
  /** False when the call already had a job and that one is returned. */
  created: boolean;
  /** Why the visit time the customer asked for was not kept. */
  scheduleNote?: string;
}

/**
 * Makes the job for a call. Safe to press twice or from two desks at once:
 * a call can only have one job (unique index on the job's registrationId),
 * and whoever comes second gets the job the first one made.
 */
export async function convertCall(registrationId: string, input: ConvertInput, actor: AccessTokenPayload): Promise<ConvertResult> {
  const call = await findCall(registrationId);
  const existing = await jobOfCall(call);
  if (existing) {
    await linkCallToJob(call._id, existing._id);
    return { job: existing, created: false };
  }
  if (call.status === 'CANCELLED' || call.status === 'CLOSED') {
    throw new ConflictError(`This call is already ${call.status.toLowerCase()}. Add a new call for new work.`, 'CALL_FINISHED');
  }
  const service = await ServiceModel.findById(input.serviceId).select('active name').lean();
  if (!service?.active) throw new ConflictError('Choose a service that is switched on in the catalogue', 'SERVICE_NOT_ACTIVE');

  const address = input.address ?? addressOfCall(call);
  const { customer } = await findOrCreateCustomerByMobile(call.phone, { name: call.fullName, email: call.email || undefined, address });
  const { note: scheduleNote, ...schedule } = await scheduleOfCall(call, input, address.pinCode);

  let job: IServiceRequest;
  try {
    job = await createServiceRequest({
      customerId: String(customer._id),
      serviceId: input.serviceId,
      addressSnapshot: { ...address, country: 'India' },
      // Where the customer really came from, not "made in the CRM".
      source: call.source === 'WEBSITE' ? 'WEBSITE' : 'CALL',
      registrationId: call._id,
      symptoms: call.issues ?? [],
      notes: notesOfCall(call, scheduleNote),
      images: call.photos ?? [],
      ...schedule,
      ...priceChoice(input),
    }, actor);
  } catch (error) {
    // Somebody else was quicker: theirs is the job. (They may also have taken
    // the last place in the slot, so any failure is checked, not just the
    // duplicate one.)
    const theirs = await jobOfCall(call);
    if (!theirs) {
      if (isDuplicateKeyError(error)) throw new ConflictError('This call is being turned into a job by someone else. Refresh and try again.', 'CALL_BEING_CONVERTED');
      throw error;
    }
    await linkCallToJob(call._id, theirs._id);
    return { job: theirs, created: false };
  }

  await RegistrationModel.updateOne({ _id: call._id }, {
    $set: { serviceRequestId: job._id, updatedBy: await resolveActor(actor.sub), ...(input.rememberService === false ? {} : { catalogServiceId: new Types.ObjectId(input.serviceId) }) },
  });
  if (call.payment) {
    await carryPaymentToJob(String(call._id));
    if (call.payment.mode === 'AFTER_SERVICE') await ServiceRequestModel.updateOne({ _id: job._id }, { $set: { paymentMode: 'AFTER_SERVICE' } });
  }
  await followJobStatus(String(job._id), await resolveActor(actor.sub));
  await logActivity({
    entityType: 'REGISTRATION', entityId: String(call._id), user: actor, action: 'CONVERTED_TO_JOB', module: 'registrations',
    newValue: { serviceRequestId: String(job._id), number: job.number, serviceId: input.serviceId },
  });
  return { job: await ServiceRequestModel.findById(job._id).orFail(), created: true, scheduleNote };
}

async function linkCallToJob(callId: Types.ObjectId, jobId: unknown) {
  await RegistrationModel.updateOne({ _id: callId, serviceRequestId: { $exists: false } }, { $set: { serviceRequestId: jobId } });
}

/** Everything the "make a job" form needs to open already filled in. */
export async function conversionPreview(registrationId: string, serviceId?: string) {
  const call = await findCall(registrationId);
  const [job, suggestion, customers] = await Promise.all([jobOfCall(call), suggestService(call), findCustomersByMobile(call.phone)]);
  const service = serviceId ?? suggestion?.serviceId;
  const chosen = service ? await ServiceModel.findOne({ _id: service, active: true }).select('categoryId').lean() : null;
  // Only to know whose time slots to offer; the price is worked out on save.
  const branch = chosen ? await branchFor(chosen.categoryId, call.pincode) : null;
  return {
    call: {
      _id: call._id, registrationNo: call.registrationNo, source: call.source, fullName: call.fullName, phone: call.phone, serviceName: call.serviceName,
      serviceCategory: call.serviceCategory, issues: call.issues, issueDescription: call.issueDescription, status: call.status,
      preferredDate: call.preferredDate, timeSlot: call.timeSlot, payment: call.payment ? { mode: call.payment.mode, status: call.payment.status, amount: call.payment.amount } : undefined,
    },
    job: job ? { _id: job._id, number: job.number, status: job.status } : null,
    suggestion,
    customer: customers[0] ? { _id: customers[0]._id, name: customers[0].name, viaApp: !!customers[0].userId } : null,
    address: addressOfCall(call),
    branch: branch ? { _id: branch._id, name: branch.name } : null,
  };
}

function branchFor(categoryId: Types.ObjectId, pinCode: string) {
  return BranchModel.findOne({ active: true, 'coverage.pinCodes': pinCode, serviceCategoryIds: categoryId }).select('name').lean();
}

// ── The job leads, the call follows ────────────────────────────────────────

/**
 * Brings the call in line with its job. Call it after ANY change of a job's
 * status with the job's id; it looks everything up itself, does nothing for a
 * job that came from no call, and changes nothing when the two already agree.
 *
 * A repeat visit (reopen) is a new job without its own call: the first job's
 * call follows the newest visit.
 */
export async function followJobStatus(serviceRequestId: string, by?: ActorSnapshot): Promise<void> {
  const fields = 'number status isReopen registrationId originalServiceRequestId createdAt';
  const job = await ServiceRequestModel.findById(serviceRequestId).select(fields).lean();
  if (!job) return;
  let first: typeof job | null = job;
  for (let hops = 0; first && !first.registrationId && first.originalServiceRequestId && hops < 20; hops++) {
    first = await ServiceRequestModel.findById(first.originalServiceRequestId).select(fields).lean();
  }
  if (!first?.registrationId) return;

  const lastVisit = await ReopenRecordModel.findOne({ originalServiceRequestId: first._id, newServiceRequestId: { $exists: true } }).sort({ reopenedAt: -1 }).select('newServiceRequestId').lean();
  const newest = lastVisit?.newServiceRequestId ? await ServiceRequestModel.findById(lastVisit.newServiceRequestId).select(fields).lean() : null;
  const current = [first, job, newest].filter((j): j is typeof job => !!j).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  const target = callStateOfJob(current);

  await linkCallToJob(first.registrationId, first._id);
  for (let attempt = 0; attempt < 3; attempt++) {
    const call = await RegistrationModel.findById(first.registrationId).select('status partPending').lean();
    if (!call || (call.status === target.status && !!call.partPending === target.partPending)) return;
    const at = new Date();
    const who = by ?? { name: `Job ${current.number}` };
    const note = `Job ${current.number}: ${jobStatusWords(current.status)}`;
    const saved = await RegistrationModel.updateOne(
      // Only from the state we just read, so two changes at once don't write the same move twice.
      { _id: first.registrationId, status: call.status, partPending: call.partPending ? true : { $ne: true } },
      {
        $set: { status: target.status, lastNote: { note, by: who, at }, ...(target.partPending ? { partPending: true } : {}) },
        ...(target.partPending ? {} : { $unset: { partPending: 1 } }),
        $push: { statusHistory: { from: call.status, to: target.status, ...(target.partPending ? { partPending: true } : {}), note, viaJob: true, by: who, at } },
      },
    );
    if (saved.modifiedCount) return;
  }
}

/** The same, for places where a call falling behind must never fail the job change itself. */
export async function followJobStatusSafely(serviceRequestId: string): Promise<void> {
  try {
    await followJobStatus(serviceRequestId);
  } catch (error) {
    console.error('[call-bridge] could not bring the call in line with job', serviceRequestId, error);
  }
}

/**
 * Follows every job saved through Mongoose without touching the job code:
 * Mongoose announces each save on the model. Changes written with updateOne /
 * findOneAndUpdate are not announced, so code doing that calls
 * followJobStatus itself.
 */
export function followJobSaves(): void {
  ServiceRequestModel.on('save', (job: IServiceRequest) => {
    const work = () => { void afterJobSave(job); };
    const session = job.$session();
    // Inside a transaction nothing is visible to other queries until it ends.
    if (session?.inTransaction()) session.once('ended', work);
    else work();
  });
}

async function afterJobSave(job: IServiceRequest) {
  if (mongoose.connection.readyState !== 1) return;
  // A job just made from a call: convertCall brings the call in line itself,
  // in the name of the person who converted it.
  const justConverted = !!job.registrationId && job.createdAt.getTime() === job.updatedAt.getTime();
  if (!justConverted) await followJobStatusSafely(String(job._id));
  await settleOpenRequest(String(job._id), job.status).catch((error) => console.error('[cancellation] could not settle the open request', error));
  await noteJobOnProfile(job).catch((error) => console.error('[customer-profiles] could not note the booking on the profile', error));
}

/** A new booking is the customer's latest activity: they move up in All Customers. */
async function noteJobOnProfile(job: IServiceRequest) {
  if (job.createdAt.getTime() !== job.updatedAt.getTime()) return;
  const lastSource = job.source === 'CUSTOMER_APP' ? 'MOBILE_APP' : 'CRM';
  await CityCallsCustomerModel.updateMany(
    { customerIds: job.customerId, lastSeenAt: { $lt: job.createdAt } },
    { $set: { lastSeenAt: job.createdAt, ...(job.registrationId ? {} : { lastSource }) }, $unset: { deletedAt: 1, deletedBy: 1 } },
  );
}

// ── Optional: make jobs without being asked ────────────────────────────────

const SETTINGS_ID = 'workspace-settings';

export interface WorkspaceSettings {
  autoConvert: boolean;
  updatedAt?: Date;
  updatedBy?: string;
}

export async function getWorkspaceSettings(): Promise<WorkspaceSettings> {
  const saved = await CustomerProfilesMetaModel.findById(SETTINGS_ID).lean();
  return { autoConvert: saved?.autoConvert === true, updatedAt: saved?.at, updatedBy: saved?.by?.name };
}

export async function saveWorkspaceSettings(input: { autoConvert: boolean }, actor: AccessTokenPayload): Promise<WorkspaceSettings> {
  const before = await getWorkspaceSettings();
  const saved = await CustomerProfilesMetaModel.findByIdAndUpdate(
    SETTINGS_ID,
    { $set: { version: 1, at: new Date(), autoConvert: input.autoConvert, by: await resolveActor(actor.sub) } },
    { upsert: true, new: true },
  );
  await logActivity({
    entityType: 'SETTINGS', entityId: actor.sub, user: actor, action: 'WORKSPACE_SETTINGS_CHANGED', module: 'customer-profiles',
    oldValue: { autoConvert: before.autoConvert }, newValue: { autoConvert: saved?.autoConvert },
  });
  return getWorkspaceSettings();
}

/**
 * With the switch on, a call whose service was matched by a person before
 * becomes a job by itself. Anything unsure (a service text not seen before,
 * a size to choose, an online payment not in yet) is left for a person.
 */
export async function autoConvertCall(registrationId: string): Promise<IServiceRequest | null> {
  // Runs behind the reply that saved the call; there may be no database left in a test or at shutdown.
  if (mongoose.connection.readyState !== 1) return null;
  try {
    const settings = await CustomerProfilesMetaModel.findById(SETTINGS_ID).lean();
    if (!settings?.autoConvert || !settings.by?.userId) return null;
    const call = await findCall(registrationId);
    if (call.serviceRequestId || call.status !== 'NEW' || !normalizePhone(call.phone)) return null;
    if (call.payment?.mode === 'ONLINE' && call.payment.status !== 'PAID') return null;
    const suggestion = await suggestService(call);
    if (suggestion?.from !== 'REMEMBERED') return null;
    // Done in the name of whoever switched it on, while they still work here.
    const owner = await UserModel.findOne({ _id: settings.by.userId, status: 'ACTIVE' }).select('role branchId').lean();
    if (!owner) return null;
    const { job } = await convertCall(registrationId, { serviceId: suggestion.serviceId }, { sub: String(owner._id), role: owner.role, branchId: owner.branchId?.toString() });
    return job;
  } catch (error) {
    console.warn('[call-bridge] call left for the office to convert:', registrationId, error instanceof Error ? error.message : error);
    return null;
  }
}
