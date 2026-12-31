import { ClientSession, Types } from 'mongoose';
import { indiaDayRange } from '../../lib/indiaDate';
import { ConflictError } from '../../lib/errors';
import { MasterModel } from '../config/master.model';
import { BranchModel, IBranch } from '../organization/organization.model';
import { RegistrationModel } from '../registrations/registration.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { businessCategoriesOfServices, businessCategoryOfMaster, guessBusinessCategory } from '../skills/businessCategory';
import { indiaMoment, isTime, sameLabel, slotSpan, slotsFromHours, toIndiaDay, toMinutes, weekdayOf, windowFromLabel } from './slotTime';
import { SlotReason, TimeSlot, toTimeSlot } from './timeSlots.types';

// One answer to "can this time still be booked?", used by the customer app,
// the website, the CRM and rescheduling alike:
//   which times   Masters → Time Slots (a branch with its own slot length on
//                 the Branches page keeps cutting them from its hours)
//   which days    the branch's holidays and closed days
//   how many      the slot's own places, else the branch's dailyCapacityPerSlot
//   already taken jobs (ServiceRequest) plus website and phone calls
//                 (Registration) that haven't become a job yet

export type SlotBranch = Pick<IBranch, '_id' | 'holidays' | 'workingHours' | 'slotMinutes' | 'dailyCapacityPerSlot' | 'coverage' | 'serviceCategoryIds'>;

/** What is known about the booking; anything left out is treated as unknown, not as "no". */
export interface BookingFacts { serviceId?: string; businessCategory?: string; pincode?: string }

export interface Exclusions { serviceRequestId?: string; registrationId?: string }

/** Windows used when no time slot has been set up at all, so customers always find something to pick. */
const DEFAULT_SLOT_MINUTES = 120;
const DEFAULT_CAPACITY = 5;
/** An online checkout that was opened but never paid stops holding its place after this long. */
const UNPAID_HOLD_MS = 30 * 60_000;

export async function loadTimeSlots(session?: ClientSession): Promise<TimeSlot[]> {
  const masters = await MasterModel.find({ masterType: 'APPOINTMENT_SLOT' }).sort({ sortOrder: 1, label: 1 }).session(session ?? null).lean();
  // Slots that were never put in an order follow the clock.
  return masters.map(toTimeSlot).sort((a, b) => a.order - b.order || (a.startTime ?? '').localeCompare(b.startTime ?? ''));
}

const generatedSlot = (window: { key: string; label: string; startTime: string; endTime: string }, order: number): TimeSlot => ({
  id: '', ...window, order, active: true, capacity: null, weekdays: [], businessCategories: [], serviceIds: [], branchIds: [], pincodes: [], cutoffMinutes: 0, blocks: [], aliases: [],
});

export interface DayPlan {
  closed: 'HOLIDAY' | 'CLOSED_DAY' | null;
  /** The branch cuts its times from its opening hours instead of using the slot list. */
  fromHours: boolean;
  slots: TimeSlot[];
}

/** The times a branch offers on an India day, before asking who the booking is for or how full they are. */
export function planDay(branch: SlotBranch, day: string, all: TimeSlot[]): DayPlan {
  if (branch.holidays.some((holiday) => toIndiaDay(holiday) === day)) return { closed: 'HOLIDAY', fromHours: false, slots: [] };
  const weekday = weekdayOf(day);
  const setHours = branch.workingHours.length > 0;
  const hours = branch.workingHours.find((row) => row.day === weekday);
  const open = !setHours || Boolean(hours && !hours.closed && hours.openTime && hours.closeTime);
  if (!open) return { closed: 'CLOSED_DAY', fromHours: false, slots: [] };

  const minutes = branch.slotMinutes || (all.some((slot) => slot.startTime) ? 0 : DEFAULT_SLOT_MINUTES);
  if (hours && minutes) {
    return { closed: null, fromHours: true, slots: slotsFromHours(hours.openTime, hours.closeTime, minutes).map(generatedSlot) };
  }
  const branchId = String(branch._id);
  const slots = all.filter((slot) => slot.active
    && (!slot.branchIds.length || slot.branchIds.includes(branchId))
    && (!slot.weekdays.length || slot.weekdays.includes(weekday))
    // "Morning" with no times was never bookable where opening hours are set.
    && (Boolean(slot.startTime) || !setHours));
  return { closed: null, fromHours: false, slots };
}

/** Whether a slot's service and pincode rules allow the booking; null when we don't know enough to say. */
function slotAllows(slot: TimeSlot, facts: BookingFacts): boolean | null {
  if (slot.pincodes.length) {
    if (!facts.pincode) return null;
    if (!slot.pincodes.includes(facts.pincode)) return false;
  }
  if (!slot.businessCategories.length && !slot.serviceIds.length) return true;
  if (facts.serviceId && slot.serviceIds.includes(facts.serviceId)) return true;
  if (facts.businessCategory && slot.businessCategories.includes(facts.businessCategory)) return true;
  return facts.businessCategory || facts.serviceId ? false : null;
}

/**
 * Slots to show for a booking. Older app versions don't say which service
 * they book: they see the slots open to everything, and the limited ones only
 * when there is nothing else.
 */
export function slotsForBooking(slots: TimeSlot[], facts: BookingFacts): TimeSlot[] {
  const allowed = slots.filter((slot) => slotAllows(slot, facts) === true);
  return allowed.length ? allowed : slots.filter((slot) => slotAllows(slot, facts) === null);
}

/** Slots a stored label can mean, best match first: its name, a name it had before, the same times, then (inside) the slot it starts in. */
function slotsNamed(slots: TimeSlot[], label: string, inside: boolean): TimeSlot[] {
  const name = sameLabel(label);
  const byName = slots.filter((slot) => sameLabel(slot.label) === name);
  if (byName.length) return byName;
  const byAlias = slots.filter((slot) => slot.aliases.some((alias) => sameLabel(alias) === name));
  if (byAlias.length) return byAlias;
  const window = windowFromLabel(label);
  if (!window) return [];
  const timed = slots.filter((slot) => isTime(slot.startTime) && isTime(slot.endTime));
  const byTimes = timed.filter((slot) => toMinutes(slot.startTime!) === window.start && toMinutes(slot.endTime!) === window.end);
  if (byTimes.length || !inside) return byTimes;
  return timed.filter((slot) => toMinutes(slot.startTime!) <= window.start && window.start < toMinutes(slot.endTime!));
}

const pickSlot = (named: TimeSlot[], facts: BookingFacts) => named.find((slot) => slotAllows(slot, facts) !== false) ?? named[0];

export type BookingChannel = 'APP' | 'CRM' | 'WEBSITE';
interface DayBooking extends BookingFacts { label: string; channel: BookingChannel }

/** What a website or phone call is about, as its business category. */
export const callCategory = (call: { serviceCategory?: string | null; serviceName?: string | null }) => guessBusinessCategory(call.serviceCategory ?? '', call.serviceName ?? '');

/** The branch a pincode's booking belongs to; with several, the one that does this kind of work. */
function chooseBranch<T extends Pick<SlotBranch, 'coverage' | 'serviceCategoryIds'>>(branches: T[], pincode: string, categoryIds: Set<string>): T | null {
  const covering = branches.filter((branch) => branch.coverage.pinCodes.includes(pincode));
  return covering.find((branch) => branch.serviceCategoryIds.some((id) => categoryIds.has(String(id)))) ?? covering[0] ?? null;
}

async function serviceCategoryIdsByBusiness(): Promise<Map<string, Set<string>>> {
  const categories = await MasterModel.find({ masterType: 'SERVICE_CATEGORY' }).select('key label meta').lean();
  const map = new Map<string, Set<string>>();
  for (const category of categories) {
    const key = businessCategoryOfMaster(category);
    if (!map.has(key)) map.set(key, new Set());
    map.get(key)!.add(String(category._id));
  }
  return map;
}

export async function branchForPincode(pincode: string, businessCategory?: string) {
  const branches = await BranchModel.find({ active: true, 'coverage.pinCodes': pincode }).sort({ _id: 1 });
  if (branches.length <= 1 || !businessCategory) return branches[0] ?? null;
  return chooseBranch(branches, pincode, (await serviceCategoryIdsByBusiness()).get(businessCategory) ?? new Set());
}

/** Everything already booked at a branch on a day, from every channel, each booking once. */
async function bookingsOn(branch: SlotBranch, day: string, exclude: Exclusions, now: Date, session?: ClientSession): Promise<DayBooking[]> {
  const { start, end } = indiaDayRange(indiaMoment(day, '12:00'));
  const jobs = await ServiceRequestModel.find({
    branchId: branch._id, scheduledDate: { $gte: start, $lt: end }, scheduledSlot: { $nin: [null, ''] }, status: { $ne: 'CANCELLED' },
    ...(exclude.serviceRequestId ? { _id: { $ne: new Types.ObjectId(exclude.serviceRequestId) } } : {}),
  }).select('scheduledSlot serviceId source registrationId addressSnapshot.pinCode').session(session ?? null).lean();

  const linked = jobs.flatMap((job) => (job.registrationId ? [job.registrationId] : []));
  if (exclude.registrationId) linked.push(new Types.ObjectId(exclude.registrationId));
  // A call that became a job is counted as that job, wherever the job now is.
  const calls = branch.coverage.pinCodes.length ? await RegistrationModel.find({
    preferredDate: { $gte: start, $lt: end }, timeSlot: { $nin: [null, ''] }, status: { $ne: 'CANCELLED' },
    pincode: { $in: branch.coverage.pinCodes }, serviceRequestId: null, _id: { $nin: linked },
    'payment.status': { $ne: 'FAILED' },
  }).select('timeSlot pincode serviceName serviceCategory source payment.status payment.updatedAt createdAt').session(session ?? null).lean() : [];
  const held = calls.filter((call) => call.payment?.status !== 'PENDING' || new Date(call.payment.updatedAt ?? call.createdAt).getTime() > now.getTime() - UNPAID_HOLD_MS);

  // Two branches can share a pincode: each call is counted at one of them only.
  const others = held.length ? await BranchModel.find({ active: true, 'coverage.pinCodes': { $in: [...new Set(held.map((call) => call.pincode))] } })
    .select('coverage.pinCodes serviceCategoryIds').sort({ _id: 1 }).session(session ?? null).lean() : [];
  const categoryIds = others.length > 1 ? await serviceCategoryIdsByBusiness() : new Map<string, Set<string>>();
  const own = held.filter((call) => {
    if (others.length <= 1) return true;
    const chosen = chooseBranch(others, call.pincode, categoryIds.get(callCategory(call)) ?? new Set());
    return !chosen || String(chosen._id) === String(branch._id);
  });

  const categories = await businessCategoriesOfServices(jobs.map((job) => job.serviceId));
  return [
    ...jobs.map((job): DayBooking => ({
      label: job.scheduledSlot!, serviceId: String(job.serviceId), businessCategory: categories.get(String(job.serviceId)),
      pincode: job.addressSnapshot?.pinCode, channel: job.source === 'CUSTOMER_APP' ? 'APP' : 'CRM',
    })),
    ...own.map((call): DayBooking => ({
      label: call.timeSlot!, businessCategory: callCategory(call), pincode: call.pincode, channel: call.source === 'WEBSITE' ? 'WEBSITE' : 'CRM',
    })),
  ];
}

export interface CheckedSlot {
  slot: TimeSlot;
  capacity: number;
  booked: number;
  byChannel: Record<BookingChannel, number>;
  reason: SlotReason | null;
  /** Why it is blocked, for the office only. */
  blockedFor?: string;
}

function reasonFor(slot: TimeSlot, day: string, branchId: string | null, full: boolean, now: Date): Pick<CheckedSlot, 'reason' | 'blockedFor'> {
  const { start, end } = slotSpan(day, slot);
  const block = slot.blocks.find((b) => b.startsAt < end && b.endsAt > start && (!b.branchIds.length || (branchId !== null && b.branchIds.includes(branchId))));
  if (block) return { reason: 'BLOCKED', blockedFor: block.reason };
  if (slot.startTime && start <= now) return { reason: 'STARTED' };
  if (slot.startTime && slot.cutoffMinutes && start.getTime() - slot.cutoffMinutes * 60_000 <= now.getTime()) return { reason: 'CUTOFF' };
  return { reason: full ? 'FULL' : null };
}

/** Counts a branch's bookings into its slots and says which can still be booked. */
export async function checkDay(branch: SlotBranch, day: string, options: { exclude?: Exclusions; session?: ClientSession; now?: Date } = {}) {
  const now = options.now ?? new Date();
  const plan = planDay(branch, day, await loadTimeSlots(options.session));
  if (plan.closed) return { ...plan, checked: [] as CheckedSlot[], otherBookings: 0 };
  const bookings = await bookingsOn(branch, day, options.exclude ?? {}, now, options.session);
  const counts = new Map<TimeSlot, Record<BookingChannel, number>>(plan.slots.map((slot) => [slot, { APP: 0, CRM: 0, WEBSITE: 0 }]));
  let otherBookings = 0;
  for (const booking of bookings) {
    const slot = pickSlot(slotsNamed(plan.slots, booking.label, true), booking);
    if (slot) counts.get(slot)![booking.channel] += 1;
    else otherBookings += 1;
  }
  const checked = plan.slots.map((slot): CheckedSlot => {
    const byChannel = counts.get(slot)!;
    const booked = byChannel.APP + byChannel.CRM + byChannel.WEBSITE;
    const capacity = slot.capacity ?? branch.dailyCapacityPerSlot ?? DEFAULT_CAPACITY;
    return { slot, capacity, booked, byChannel, ...reasonFor(slot, day, String(branch._id), booked >= capacity, now) };
  });
  return { ...plan, checked, otherBookings };
}

const REFUSALS: Record<SlotReason, [message: string, code: string]> = {
  STARTED: ['This time slot has already started', 'SLOT_PAST'],
  CUTOFF: ['Booking for this time slot has closed, please pick a later one', 'SLOT_CUTOFF'],
  BLOCKED: ['This time slot is not available right now, please pick another', 'SLOT_BLOCKED'],
  FULL: ['This time slot is fully booked, please pick another', 'SLOT_FULL'],
};

export interface SlotCheck {
  day: string;
  label: string;
  facts: BookingFacts;
  exclude?: Exclusions;
  /**
   * A booking that already has this very time (the office is only choosing its
   * branch): rules about taking new bookings don't undo what was promised.
   */
  alreadyPromised?: boolean;
  /** Accept a time inside a slot ("01:30 PM", or the website's older windows). */
  inside?: boolean;
  session?: ClientSession;
  now?: Date;
}

/** Throws a plain-English 409 unless the slot can be booked. Null when a promised time is no longer in the list. */
export async function requireSlot(branch: SlotBranch, check: SlotCheck): Promise<TimeSlot | null> {
  const now = check.now ?? new Date();
  if (check.day < toIndiaDay(now)) throw new ConflictError('Choose today or a future date', 'PAST_DATE');
  const { closed, slots, checked } = await checkDay(branch, check.day, { exclude: check.exclude, session: check.session, now });
  if (closed) throw new ConflictError('This branch is closed on the selected date', 'SLOT_DAY_CLOSED');
  const named = slotsNamed(slots, check.label, Boolean(check.inside));
  if (!named.length) {
    if (check.alreadyPromised) return null;
    throw new ConflictError('Choose an available appointment slot', 'INVALID_SLOT');
  }
  const slot = pickSlot(named, check.facts);
  if (!check.alreadyPromised && slotAllows(slot, check.facts) === false) throw new ConflictError('This time slot is not offered for this service, please pick another', 'SLOT_NOT_FOR_SERVICE');
  const reason = checked.find((row) => row.slot === slot)!;
  const full = reason.booked >= reason.capacity;
  const refusal = check.alreadyPromised && (reason.reason === 'CUTOFF' || reason.reason === 'BLOCKED') ? (full ? 'FULL' : null) : reason.reason;
  if (refusal) throw new ConflictError(...REFUSALS[refusal]);
  return slot;
}

/** The same rules where no branch covers the address: times only, as nobody knows yet how full they are. */
export async function checkWithoutBranch(day: string, now = new Date()): Promise<{ slot: TimeSlot; reason: SlotReason | null }[]> {
  const weekday = weekdayOf(day);
  return (await loadTimeSlots())
    .filter((slot) => slot.active && !slot.branchIds.length && (!slot.weekdays.length || slot.weekdays.includes(weekday)))
    .map((slot) => ({ slot, reason: reasonFor(slot, day, null, false, now).reason }));
}

export function requireSlotWithoutBranch(rows: { slot: TimeSlot; reason: SlotReason | null }[], label: string, facts: BookingFacts): TimeSlot {
  const slot = pickSlot(slotsNamed(rows.map((row) => row.slot), label, true), facts);
  if (!slot) throw new ConflictError('Choose an available appointment slot', 'INVALID_SLOT');
  if (slotAllows(slot, facts) === false) throw new ConflictError('This time slot is not offered for this service, please pick another', 'SLOT_NOT_FOR_SERVICE');
  const reason = rows.find((row) => row.slot === slot)!.reason;
  if (reason) throw new ConflictError(...REFUSALS[reason]);
  return slot;
}
