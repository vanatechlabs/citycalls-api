import { ClientSession, Types } from 'mongoose';
import { env } from '../../config/env';
import { AppError, ConflictError, InvalidTransitionError, NotFoundError } from '../../lib/errors';
import { isWhatsAppEnabled, sendWhatsApp } from '../../lib/whatsappAdapter';
import { NavbarMenuModel } from '../websites/city-calls/navbar/navbarMenu.model';
import { NavbarServiceModel } from '../websites/city-calls/navbar/navbarService.model';
import { BranchModel, SubBranchModel } from '../organization/organization.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { withBookedSlot } from '../time-slots';
import { sameLabel, toIndiaDay } from '../time-slots/slotTime';
import { UserModel } from '../users/users.model';
import {
  CallOwner, CallOwnerType, IRegistration, REGISTRATION_STATUSES, REGISTRATION_TRANSITIONS, RegistrationActor, RegistrationModel, takesSpareParts,
  PaymentStatus, RegistrationSource, RegistrationStatus,
} from './registration.model';
import { nextRegistrationNo } from './registrationNumber';
import { contactFromRegistration, syncCustomerSafely } from '../customer-profiles/customerProfile.sync';

// Shared with other modules; re-exported so the controller keeps one import.
export { resolveActor } from '../../lib/actor';

function isDuplicateKeyError(error: unknown) {
  return typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000;
}

// The part that makes jobs out of calls. Loaded when first needed: it depends
// on the job and notification code, which in turn depends on this file.
const callBridge = () => import('../customer-profiles/callBridge.service');

// With automatic conversion switched on, a call we know the service of becomes
// a job. Behind the reply: a booking never waits for it or fails because of it.
function convertIfAutomatic(registrationId: string) {
  void callBridge()
    .then((bridge) => bridge.autoConvertCall(registrationId))
    .catch((error: unknown) => console.error('[registrations] automatic conversion failed', error));
}

type VisitTime = Partial<Pick<IRegistration, 'preferredDate' | 'timeSlot' | 'pincode' | 'serviceName' | 'serviceCategory'>>;

/**
 * Saves a call together with the check that its visit time is still free, so
 * the last place can't be sold twice. A time that is in nobody's slot list (an
 * agreed "custom time", or an older website's own hours) holds no place: the
 * call is saved with it as a wish, because losing the enquiry would be worse.
 * `neverRefuse` is for the website, which offers fixed times without knowing
 * what is free: a full, closed or past time is then a wish as well.
 */
async function saveAtVisitTime<T>(visit: VisitTime, save: (session?: ClientSession, wish?: boolean) => Promise<T>, { callId, neverRefuse = false }: { callId?: string; neverRefuse?: boolean } = {}): Promise<T> {
  if (!visit.preferredDate || !visit.timeSlot) return save();
  try {
    return await withBookedSlot({
      date: visit.preferredDate, slot: visit.timeSlot, pincode: visit.pincode, serviceName: visit.serviceName, serviceCategory: visit.serviceCategory, excludeRegistrationId: callId,
    }, save);
  } catch (error) {
    if (error instanceof ConflictError && (neverRefuse || error.errors.some((e) => e.code === 'INVALID_SLOT'))) return save(undefined, true);
    throw error;
  }
}

/** `ownTimes`: Help Now and HiGlow offer their own times, not the ones in Masters. */
async function insertRegistration(data: Record<string, unknown>, source: RegistrationSource, actor: RegistrationActor, { ownTimes = false } = {}) {
  const now = new Date();
  for (let attempt = 0; ; attempt++) {
    try {
      const save = async (session?: ClientSession, wish = false) => (await RegistrationModel.create([{
        ...data,
        // The office itself chose its own unusual time; a website wish still has to be agreed.
        ...(wish && source === 'WEBSITE' ? { timeToConfirm: true } : {}),
        // CC2026100705 style, from Settings → Registration Number. A retry
        // takes the next number, so a clash with an older one just skips it.
        registrationNo: await nextRegistrationNo(),
        source,
        status: 'NEW',
        statusHistory: [{ to: 'NEW', by: actor, at: now }],
        createdBy: actor,
        updatedBy: actor,
        // Website and admin entries alike stay unread (sidebar count + popup
        // for every admin) until someone opens them.
      }], { session }))[0];
      const registration = ownTimes ? await save() : await saveAtVisitTime(data as VisitTime, save, { neverRefuse: source === 'WEBSITE' });
      // Customer Section: this mobile's profile (made on the first call).
      await syncCustomerSafely({ ...contactFromRegistration(registration), isNew: true });
      convertIfAutomatic(registration._id.toString());
      return registration;
    } catch (error) {
      if (!isDuplicateKeyError(error) || attempt >= 4) throw error;
    }
  }
}

// "Add New Call" in admin: the customer gets the same "service request
// received" WhatsApp as a website booking.
export async function createRegistration(data: Record<string, unknown>, actor: RegistrationActor) {
  const { callOwner, ...rest } = data as Record<string, unknown> & { callOwner?: CallOwnerInput | null };
  const owner = callOwner ? await resolveCallOwner(callOwner) : undefined;
  const registration = await insertRegistration({ ...rest, ...(owner && { callOwner: owner }) }, 'ADMIN', actor);
  notifyBookingReceived(registration, 'admin-add-call');
  return registration;
}

// ── Call Owner ─────────────────────────────────────────────────────────────
interface CallOwnerInput {
  type: CallOwnerType;
  refId: string;
}

// People who don't sit in the office: not offered as a call's owner.
export const NON_OFFICE_ROLES = ['TECHNICIAN', 'VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN', 'OUTSOURCED_PARTNER', 'CUSTOMER', 'BUSINESS_CUSTOMER'];

// Everyone and every branch a call can be given to. Served from here (not
// /users and /branches) because call staff may not have access to those.
export async function listCallOwners() {
  const [staff, branches, subBranches] = await Promise.all([
    UserModel.find({ status: 'ACTIVE', role: { $nin: NON_OFFICE_ROLES } }).select('name role').sort({ name: 1 }).lean(),
    BranchModel.find({ active: true }).select('name').sort({ name: 1 }).lean(),
    SubBranchModel.find({ active: true }).select('name branchId').sort({ name: 1 }).lean(),
  ]);
  const branchName = new Map(branches.map((b) => [b._id.toString(), b.name]));
  return {
    staff: staff.map((u) => ({ refId: u._id.toString(), name: u.name, role: u.role as string })),
    branches: branches.map((b) => ({ refId: b._id.toString(), name: b.name })),
    subBranches: subBranches.map((s) => ({ refId: s._id.toString(), name: s.name, branch: branchName.get(s.branchId.toString()) })),
  };
}

async function resolveCallOwner({ type, refId }: CallOwnerInput): Promise<CallOwner> {
  const found = type === 'STAFF'
    ? await UserModel.findOne({ _id: refId, status: 'ACTIVE', role: { $nin: NON_OFFICE_ROLES } }).select('name').lean()
    : type === 'BRANCH'
      ? await BranchModel.findOne({ _id: refId, active: true }).select('name').lean()
      : await SubBranchModel.findOne({ _id: refId, active: true }).select('name').lean();
  if (!found) {
    const message = 'This call owner is no longer available — pick another one';
    throw new AppError(422, message, [{ field: 'callOwner', code: 'INVALID_CALL_OWNER', message }]);
  }
  return { type, refId: new Types.ObjectId(refId), name: found.name };
}

/** Gives many calls to one owner (null clears it). */
export async function bulkSetCallOwner(ids: string[], callOwner: CallOwnerInput | null, actor: RegistrationActor) {
  const owner = callOwner ? await resolveCallOwner(callOwner) : null;
  const result = await RegistrationModel.updateMany(
    { _id: { $in: ids } },
    owner ? { $set: { callOwner: owner, updatedBy: actor } } : { $set: { updatedBy: actor }, $unset: { callOwner: 1 } }
  );
  return { updated: result.matchedCount, callOwner: owner };
}

const WEBSITE_ACTOR: RegistrationActor = { name: 'Website' };

// Website booking form. The service comes in as its page slug and is matched
// to the Navbar List link at /services/<slug> for id, name and category.
export async function createWebsiteRegistration(
  data: Record<string, unknown> & { serviceSlug: string; serviceName: string }
) {
  const { serviceSlug, serviceName, ...rest } = data;
  const navService = await NavbarServiceModel.findOne({ path: `/services/${serviceSlug}` }).lean();
  const menu = navService ? await NavbarMenuModel.findById(navService.menuId).select('name').lean() : null;

  const registration = await insertRegistration(
    {
      ...rest,
      serviceId: navService?._id,
      serviceName: navService?.name ?? serviceName,
      serviceCategory: menu?.name,
    },
    'WEBSITE',
    WEBSITE_ACTOR
  );
  return confirmWebsiteBooking(registration);
}

export const HELP_NOW_SERVICE_CATEGORY = 'Help Now';
// HiGlow (beauty & salon by CityCalls, higlow.in) bookings → HiGlow Call Section.
export const HIGLOW_SERVICE_CATEGORY = 'HiGlow';
// Calls from the other websites, each with its own call section in admin.
export const OWN_SECTION_CATEGORIES = [HELP_NOW_SERVICE_CATEGORY, HIGLOW_SERVICE_CATEGORY];
type SiteCategory = typeof HELP_NOW_SERVICE_CATEGORY | typeof HIGLOW_SERVICE_CATEGORY;

// A booking from the Help Now / HiGlow website. Their services aren't Navbar
// List links, so the name comes from the booking and the category is the
// site's. `notify: false` for an online booking whose payment hasn't come in
// yet: the customer gets the "booking received" WhatsApp only once it's paid.
async function createSiteRegistration(
  category: SiteCategory,
  data: Record<string, unknown> & { serviceName: string },
  { notify = true }: { notify?: boolean } = {}
) {
  const registration = await insertRegistration({ ...data, serviceCategory: category }, 'WEBSITE', WEBSITE_ACTOR, { ownTimes: true });
  const summary = notify
    ? confirmWebsiteBooking(registration)
    : { registrationNo: registration.registrationNo, serviceName: registration.serviceName };
  return { ...summary, id: registration._id.toString() };
}

// A customer who retried an unpaid online booking: the same call is updated
// with the new details instead of a second call being made.
async function updateSiteRegistration(category: SiteCategory, id: string, data: Record<string, unknown>) {
  const registration = await RegistrationModel.findOneAndUpdate(
    { _id: id, serviceCategory: category },
    { $set: { ...data, updatedBy: WEBSITE_ACTOR } },
    { new: true, runValidators: true }
  );
  if (!registration) throw new NotFoundError('Registration not found');
  return { registrationNo: registration.registrationNo, serviceName: registration.serviceName, id: registration._id.toString() };
}

type SitePaymentPatch = { status: 'PAID' | 'FAILED'; paymentId?: string; paidAt?: Date; failureReason?: string };

// Online payment result on a website call: FAILED keeps it as a lead to
// call back; PAID also sends the customer the "booking received" WhatsApp.
async function setSitePayment(category: SiteCategory, id: string, patch: SitePaymentPatch) {
  const set: Record<string, unknown> = { 'payment.status': patch.status, 'payment.updatedAt': new Date() };
  if (patch.paymentId) set['payment.paymentId'] = patch.paymentId;
  if (patch.paidAt) set['payment.paidAt'] = patch.paidAt;
  if (patch.status === 'FAILED') set['payment.failureReason'] = (patch.failureReason ?? 'Payment failed').slice(0, 300);
  const registration = await RegistrationModel.findOneAndUpdate(
    { _id: id, serviceCategory: category },
    patch.status === 'PAID' ? { $set: set, $unset: { 'payment.failureReason': '' } } : { $set: set },
    { new: true }
  );
  if (!registration) throw new NotFoundError('Registration not found');
  if (patch.status === 'PAID') {
    // Paid after the office had already made the job: the job must know, or the customer is asked to pay again.
    if (registration.serviceRequestId) await (await callBridge()).carryPaymentToJob(id);
    else convertIfAutomatic(id);
  }
  const summary = patch.status === 'PAID'
    ? confirmWebsiteBooking(registration)
    : { registrationNo: registration.registrationNo, serviceName: registration.serviceName };
  return { ...summary, id: registration._id.toString() };
}

// Help Now booking → a call in Admin → Help Now Call Section.
export const createHelpNowRegistration = (data: Record<string, unknown> & { serviceName: string }, options?: { notify?: boolean }) =>
  createSiteRegistration(HELP_NOW_SERVICE_CATEGORY, data, options);
export const updateHelpNowRegistration = (id: string, data: Record<string, unknown>) =>
  updateSiteRegistration(HELP_NOW_SERVICE_CATEGORY, id, data);
export const setHelpNowPayment = (id: string, patch: SitePaymentPatch) => setSitePayment(HELP_NOW_SERVICE_CATEGORY, id, patch);

// HiGlow booking → a call in Admin → HiGlow Call Section.
export const createHiGlowRegistration = (data: Record<string, unknown> & { serviceName: string }, options?: { notify?: boolean }) =>
  createSiteRegistration(HIGLOW_SERVICE_CATEGORY, data, options);
export const updateHiGlowRegistration = (id: string, data: Record<string, unknown>) =>
  updateSiteRegistration(HIGLOW_SERVICE_CATEGORY, id, data);
export const setHiGlowPayment = (id: string, patch: SitePaymentPatch) => setSitePayment(HIGLOW_SERVICE_CATEGORY, id, patch);

type SavedRegistration = Awaited<ReturnType<typeof insertRegistration>>;

// Runs in the background — saving the call never waits on WhatsApp.
function notifyBookingReceived(registration: SavedRegistration, source: string) {
  void sendBookingWhatsApp(registration._id.toString(), {
    phone: registration.phone,
    name: registration.fullName,
    registrationNo: registration.registrationNo,
    params: serviceBookingWhatsAppParams(registration),
    source,
  });
}

function confirmWebsiteBooking(registration: SavedRegistration) {
  notifyBookingReceived(registration, 'website-service-booking');
  // Only what the customer needs to see on the thank-you screen.
  return { registrationNo: registration.registrationNo, serviceName: registration.serviceName };
}

const firstNameOf = (name: string) => name.trim().split(/\s+/)[0] || 'there';

// "12 Oct 2026" in India time.
const formatBookingDate = (date: Date) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(date);

// AiSensy campaign "CityCalls Services Received" (approved template):
//   {{1}} first name · {{2}} service · {{3}} problem · {{4}} preferred slot · {{5}} booking ID
export function serviceBookingWhatsAppParams(input: {
  fullName: string;
  serviceName: string;
  issues?: string[];
  issueDescription?: string;
  preferredDate?: Date | null;
  timeSlot?: string | null;
  registrationNo: string;
}) {
  const issues = (input.issues ?? []).map((i) => i.trim()).filter(Boolean);
  const problem = issues.length ? issues.join(', ') : input.issueDescription?.trim() || 'General service';
  const date = input.preferredDate && !Number.isNaN(new Date(input.preferredDate).getTime()) ? formatBookingDate(new Date(input.preferredDate)) : '';
  const slot = [date, input.timeSlot?.trim()].filter(Boolean).join(', ') || 'To be confirmed by our team';
  // WhatsApp template values can't be very long or hold new lines.
  const clean = (value: string, max: number) => {
    const flat = value.replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  };
  return [firstNameOf(input.fullName), clean(input.serviceName, 100), clean(problem, 200), clean(slot, 80), input.registrationNo];
}

// Sends the "we got your service request" WhatsApp (CityCalls banner as the
// header image) and saves the result on the registration. Never throws.
async function sendBookingWhatsApp(
  registrationId: string,
  input: { phone: string; name: string; registrationNo: string; params: string[]; source: string }
) {
  let whatsapp: { status: 'SENT' | 'FAILED' | 'SKIPPED'; at: Date; error?: string };
  if (!isWhatsAppEnabled()) {
    whatsapp = { status: 'SKIPPED', at: new Date() };
  } else {
    try {
      await sendWhatsApp({
        to: input.phone,
        campaignName: env.aisensy.serviceBookingCampaign,
        userName: input.name,
        variables: input.params,
        source: input.source,
        media: { url: env.aisensy.serviceBookingMediaUrl, filename: 'citycalls.jpg' },
      });
      whatsapp = { status: 'SENT', at: new Date() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[registrations] WhatsApp "${env.aisensy.serviceBookingCampaign}" failed for ${input.registrationNo}: ${message}`);
      whatsapp = { status: 'FAILED', at: new Date(), error: message.slice(0, 500) };
    }
  }
  await RegistrationModel.updateOne({ _id: registrationId }, { $set: { whatsapp } }).catch((error: unknown) => {
    console.error('[registrations] could not save WhatsApp status', error);
  });
}

// Unread = not yet opened in admin. Sidebar badges use byCategory (and
// newByCategory on each "New Call" link); the popup uses latest to announce
// new ones.
export async function getUnreadRegistrations() {
  const filter = { viewedAt: { $exists: false } };
  const [byCategoryRows, latest] = await Promise.all([
    RegistrationModel.aggregate<{ _id: { category: string | null; service: string | null; group: string | null; status: RegistrationStatus }; count: number }>([
      { $match: filter },
      { $group: { _id: { category: '$serviceCategory', service: '$serviceName', group: '$serviceGroup', status: '$status' }, count: { $sum: 1 } } },
    ]),
    RegistrationModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(10)
      .select('registrationNo fullName phone serviceName serviceCategory source createdBy createdAt')
      .lean(),
  ]);

  const byCategory: Record<string, number> = {};
  const newByCategory: Record<string, number> = {};
  // Help Now Call Section: per service.
  const byService: Record<string, number> = {};
  const newByService: Record<string, number> = {};
  // HiGlow Call Section: per menu category.
  const higlowByService: Record<string, number> = {};
  const higlowNewByService: Record<string, number> = {};
  for (const row of byCategoryRows) {
    const category = row._id.category ?? 'Uncategorised';
    const isNew = row._id.status === 'NEW';
    if (category === HIGLOW_SERVICE_CATEGORY) {
      const group = row._id.group ?? 'Other';
      higlowByService[group] = (higlowByService[group] ?? 0) + row.count;
      if (isNew) higlowNewByService[group] = (higlowNewByService[group] ?? 0) + row.count;
      continue;
    }
    if (category === HELP_NOW_SERVICE_CATEGORY) {
      const service = row._id.service ?? 'Other';
      byService[service] = (byService[service] ?? 0) + row.count;
      if (isNew) newByService[service] = (newByService[service] ?? 0) + row.count;
      continue;
    }
    byCategory[category] = (byCategory[category] ?? 0) + row.count;
    if (isNew) newByCategory[category] = (newByCategory[category] ?? 0) + row.count;
  }
  const sum = (counts: Record<string, number>) => Object.values(counts).reduce((total, n) => total + n, 0);
  return {
    // City Calls (Service Call Section) only.
    total: sum(byCategory),
    byCategory,
    newTotal: sum(newByCategory),
    newByCategory,
    helpNow: { total: sum(byService), byService, newTotal: sum(newByService), newByService },
    higlow: { total: sum(higlowByService), byService: higlowByService, newTotal: sum(higlowNewByService), newByService: higlowNewByService },
    latest,
  };
}

// Opening a list page marks the unread rows it shows as read.
export async function markRegistrationsViewed(ids: string[], actor: RegistrationActor) {
  const result = await RegistrationModel.updateMany(
    { _id: { $in: ids }, viewedAt: { $exists: false } },
    { $set: { viewedAt: new Date(), viewedBy: actor } }
  );
  return { updated: result.modifiedCount };
}

// First open in admin marks it read; later opens change nothing.
export async function markRegistrationViewed(id: string, actor: RegistrationActor) {
  const registration = await RegistrationModel.findOneAndUpdate(
    { _id: id, viewedAt: { $exists: false } },
    { $set: { viewedAt: new Date(), viewedBy: actor } },
    { new: true }
  );
  if (registration) return registration;
  const existing = await RegistrationModel.findById(id);
  if (!existing) throw new NotFoundError('Registration not found');
  return existing;
}

interface RegistrationFilterParams {
  q?: string;
  source?: RegistrationSource;
  serviceCategory?: string;
  serviceName?: string;
  serviceGroup?: string;
  website?: 'CITY_CALLS' | 'HELP_NOW' | 'HIGLOW';
  paymentStatus?: PaymentStatus;
  serviceId?: string;
  ownerId?: string;
  from?: string;
  to?: string;
}

interface ListRegistrationsParams extends RegistrationFilterParams {
  status?: RegistrationStatus;
  // Pending Parts Call (true) vs the other Pending calls (false).
  partPending?: boolean;
  page: number;
  limit: number;
}

// The business runs on India time, so "today" and date filters are IST
// calendar days regardless of the server's own timezone.
const IST_OFFSET_MS = 330 * 60 * 1000;

function istDayStart(day: string) {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - IST_OFFSET_MS);
}

function istTodayStart() {
  const istNow = new Date(Date.now() + IST_OFFSET_MS);
  return istDayStart(istNow.toISOString().slice(0, 10));
}

function buildFilter(params: RegistrationFilterParams) {
  const filter: Record<string, unknown> = {};

  if (params.source) filter.source = params.source;
  if (params.serviceCategory) filter.serviceCategory = params.serviceCategory;
  // Help Now and HiGlow calls have their own sections; City Calls lists leave them out.
  else if (params.website === 'HELP_NOW') filter.serviceCategory = HELP_NOW_SERVICE_CATEGORY;
  else if (params.website === 'HIGLOW') filter.serviceCategory = HIGLOW_SERVICE_CATEGORY;
  else if (params.website === 'CITY_CALLS') filter.serviceCategory = { $nin: OWN_SECTION_CATEGORIES };
  if (params.serviceName) filter.serviceName = params.serviceName;
  if (params.serviceGroup) filter.serviceGroup = params.serviceGroup;
  if (params.paymentStatus) filter['payment.status'] = params.paymentStatus;
  // Cast explicitly — this filter also feeds aggregate(), which doesn't cast.
  if (params.serviceId) filter.serviceId = new Types.ObjectId(params.serviceId);
  if (params.ownerId === 'none') filter.callOwner = { $exists: false };
  else if (params.ownerId) filter['callOwner.refId'] = new Types.ObjectId(params.ownerId);
  if (params.from || params.to) {
    const createdAt: Record<string, Date> = {};
    if (params.from) createdAt.$gte = istDayStart(params.from);
    if (params.to) createdAt.$lt = new Date(istDayStart(params.to).getTime() + 24 * 60 * 60 * 1000);
    filter.createdAt = createdAt;
  }
  if (params.q) {
    const escapedQuery = params.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = ['registrationNo', 'fullName', 'phone', 'email', 'serviceName', 'city', 'couponCode'].map((field) => ({
      [field]: { $regex: escapedQuery, $options: 'i' },
    }));
  }

  return filter;
}

export async function listRegistrations(params: ListRegistrationsParams) {
  const filter = buildFilter(params);
  if (params.status) filter.status = params.status;
  if (params.partPending !== undefined) filter.partPending = params.partPending ? true : { $ne: true };

  const [items, total] = await Promise.all([
    RegistrationModel.find(filter)
      .sort({ createdAt: -1 })
      .skip((params.page - 1) * params.limit)
      .limit(params.limit)
      .lean(),
    RegistrationModel.countDocuments(filter),
  ]);

  // "Updated By" shows the person's current role under their name; the
  // snapshot only keeps the name, so look roles up for this page's rows.
  const updaterIds = [...new Set(items.map((r) => r.updatedBy?.userId?.toString()).filter(Boolean))];
  const users = updaterIds.length ? await UserModel.find({ _id: { $in: updaterIds } }).select('role').lean() : [];
  const roleById = new Map(users.map((u) => [u._id.toString(), u.role]));
  const withRoles = items.map((r) => {
    const role = r.updatedBy?.userId && roleById.get(r.updatedBy.userId.toString());
    return role ? { ...r, updatedBy: { ...r.updatedBy!, role } } : r;
  });

  return { items: withRoles, total, page: params.page, limit: params.limit };
}

export async function getRegistrationStats(params: RegistrationFilterParams) {
  const filter = buildFilter(params);

  // Category tab counts ignore the category / service filters themselves, so
  // every tab keeps showing its own number while another tab is selected.
  const crossCategoryFilter = buildFilter({ ...params, serviceCategory: undefined, serviceName: undefined, serviceId: undefined });

  const [byStatusRows, byCategoryRows, today, couponApplied, categories, pendingParts] = await Promise.all([
    RegistrationModel.aggregate<{ _id: RegistrationStatus; count: number }>([
      { $match: filter },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    RegistrationModel.aggregate<{ _id: { category: string | null; status: RegistrationStatus }; count: number }>([
      { $match: crossCategoryFilter },
      { $group: { _id: { category: '$serviceCategory', status: '$status' }, count: { $sum: 1 } } },
    ]),
    RegistrationModel.countDocuments({ ...filter, createdAt: { ...(filter.createdAt as object), $gte: istTodayStart() } }),
    RegistrationModel.countDocuments({ ...filter, couponCode: { $nin: [null, ''] } }),
    // Every category ever used, unfiltered, for the list's category dropdown.
    RegistrationModel.distinct('serviceCategory'),
    // Of the PENDING ones, those waiting for a spare part (Pending Parts Call).
    RegistrationModel.countDocuments({ ...filter, status: 'PENDING', partPending: true }),
  ]);

  const byStatus = Object.fromEntries(REGISTRATION_STATUSES.map((s) => [s, 0])) as Record<RegistrationStatus, number>;
  for (const row of byStatusRows) byStatus[row._id] = row.count;

  // { "Home Appliance": { NEW: 3, ACTIVE: 1, PENDING: 0, ... }, ... }
  const byCategory: Record<string, Record<RegistrationStatus, number>> = {};
  for (const row of byCategoryRows) {
    const category = row._id.category ?? 'Uncategorised';
    byCategory[category] ??= Object.fromEntries(REGISTRATION_STATUSES.map((s) => [s, 0])) as Record<RegistrationStatus, number>;
    byCategory[category][row._id.status] = row.count;
  }

  return {
    total: Object.values(byStatus).reduce((sum, n) => sum + n, 0),
    today,
    couponApplied,
    byStatus,
    pendingParts,
    byCategory,
    categories: (categories as (string | null)[]).filter((c): c is string => !!c).sort(),
  };
}

// A call that became a job is part of that job's history (and of the money on
// it), so it stays; the rest are deleted.
export async function bulkDeleteRegistrations(ids: string[]) {
  const result = await RegistrationModel.deleteMany({ _id: { $in: ids }, serviceRequestId: { $exists: false } });
  const kept = await RegistrationModel.countDocuments({ _id: { $in: ids } });
  return { deleted: result.deletedCount, kept };
}

export async function getRegistration(id: string) {
  const registration = await RegistrationModel.findById(id);
  if (!registration) throw new NotFoundError('Registration not found');
  return registration;
}

const dayOf = (date?: Date | string | null) => (date ? toIndiaDay(date) : '');

const CONTACT_FIELDS = ['fullName', 'phone', 'email', 'altPhone', 'address', 'city', 'state', 'pincode'];

export async function updateRegistration(id: string, data: Record<string, unknown>, actor: RegistrationActor) {
  const { callOwner, ...rest } = data as Record<string, unknown> & { callOwner?: CallOwnerInput | null };
  const set: Record<string, unknown> = { ...rest, updatedBy: actor };
  const current = await RegistrationModel.findById(id).select('callOwner preferredDate timeSlot pincode serviceName serviceCategory serviceRequestId').lean();
  if (!current) throw new NotFoundError('Registration not found');
  if (callOwner) {
    // An owner that has since left can stay on the call; only a new pick is checked.
    const unchanged = current.callOwner?.type === callOwner.type && String(current.callOwner.refId) === callOwner.refId;
    if (!unchanged) set.callOwner = await resolveCallOwner(callOwner);
  }
  const wanted: VisitTime = { ...current, ...rest };
  const timeChanged = dayOf(wanted.preferredDate) !== dayOf(current.preferredDate) || sameLabel(wanted.timeSlot ?? '') !== sameLabel(current.timeSlot ?? '');
  const unset = { ...(callOwner === null && { callOwner: 1 as const }), ...(timeChanged && { timeToConfirm: 1 as const }) };
  const save = (session?: ClientSession) => RegistrationModel.findByIdAndUpdate(
    id,
    { $set: set, ...(Object.keys(unset).length && { $unset: unset }) },
    { new: true, runValidators: true, session }
  );
  if (timeChanged && current.serviceRequestId) {
    const job = await ServiceRequestModel.findById(current.serviceRequestId).select('number').lean();
    if (job) throw new ConflictError(`This call became job ${job.number}. Move the visit on the job.`, 'CALL_FOLLOWS_JOB');
  }
  // A time that stays as it was is never checked again, even if that slot is full or gone by now.
  // The Help Now and HiGlow sections offer their own times.
  const checked = timeChanged && !OWN_SECTION_CATEGORIES.includes(current.serviceCategory ?? '');
  const registration = checked ? await saveAtVisitTime(wanted, save, { callId: id }) : await save();
  if (!registration) throw new NotFoundError('Registration not found');
  // Corrected name / mobile / address → the customer profile follows.
  if (CONTACT_FIELDS.some((field) => field in data)) await syncCustomerSafely(contactFromRegistration(registration));
  return registration;
}

// Moves a call to another status with a note; only the moves in
// REGISTRATION_TRANSITIONS are allowed. partPending (with PENDING) tags it
// "Pending Parts"; a Pending call can also switch between Pending and
// Pending Parts — it stays a Pending call, only the tag changes.
export async function transitionRegistration(
  id: string,
  to: RegistrationStatus,
  note: string,
  actor: RegistrationActor,
  partPending = false,
) {
  const registration = await RegistrationModel.findById(id);
  if (!registration) throw new NotFoundError('Registration not found');

  if (registration.serviceRequestId) {
    const job = await ServiceRequestModel.findById(registration.serviceRequestId).select('number').lean();
    // Two places moving the same work apart from each other is how calls got lost.
    if (job) throw new ConflictError(`This call became job ${job.number}. Change the job; the call follows it by itself.`, 'CALL_FOLLOWS_JOB');
  }

  const from = registration.status;
  const part = to === 'PENDING' && partPending;
  if (part && !takesSpareParts(registration.serviceCategory)) throw new ConflictError('Pending Parts is only for Home Appliance calls.', 'NO_SPARE_PARTS');
  if (from === 'PENDING' && to === 'PENDING') {
    if (!!registration.partPending === part) throw new ConflictError(`The call is already ${part ? 'in Pending Parts' : 'Pending'}`);
  } else {
    const allowed = REGISTRATION_TRANSITIONS[from] ?? [];
    if (!allowed.includes(to)) throw new InvalidTransitionError(from, allowed);
  }

  const now = new Date();
  registration.lastNote = { note, by: actor, at: now };
  registration.status = to;
  registration.partPending = part || undefined;
  registration.statusHistory.push({ from, to, ...(part && { partPending: true }), note, by: actor, at: now });
  registration.updatedBy = actor;
  return registration.save();
}

/**
 * Moves many calls at once, each with the same note and through the same
 * rules as a single move. A call that can't make the move is skipped and
 * reported; the others still go through.
 */
export async function bulkTransitionRegistrations(
  ids: string[],
  to: RegistrationStatus,
  note: string,
  actor: RegistrationActor,
  partPending = false,
) {
  const unique = [...new Set(ids)];
  const known = await RegistrationModel.find({ _id: { $in: unique } }).select('registrationNo').lean();
  const numberById = new Map(known.map((r) => [r._id.toString(), r.registrationNo]));
  const failed: { id: string; registrationNo: string; message: string }[] = [];
  let moved = 0;
  for (const id of unique) {
    try {
      await transitionRegistration(id, to, note, actor, partPending);
      moved += 1;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      failed.push({ id, registrationNo: numberById.get(id) ?? 'Deleted call', message: error.message });
    }
  }
  return { moved, failed };
}

export async function deleteRegistration(id: string) {
  const registration = await RegistrationModel.findOneAndDelete({ _id: id, serviceRequestId: { $exists: false } });
  if (registration) return;
  if (await RegistrationModel.exists({ _id: id })) throw new ConflictError('This call became a job and is part of its history, so it cannot be deleted.', 'CALL_HAS_JOB');
  throw new NotFoundError('Registration not found');
}
