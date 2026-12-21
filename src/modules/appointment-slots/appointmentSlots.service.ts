import { ClientSession } from 'mongoose';
import { indiaDay, indiaDayRange } from '../../lib/indiaDate';
import { MasterModel } from '../config/master.model';
import { BranchModel } from '../organization/organization.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { NotFoundError, ConflictError } from '../../lib/errors';

// Per docs/manish/08-customer-app-functional-plan.md §2's
// GET /appointment-slots?branchId=&date= — per-branch capacity (not
// per-technician, no vendor app/technician-scheduling system exists yet),
// checked against the shared APPOINTMENT_SLOT master list.

const dayRange = indiaDayRange;

type BranchHours = { holidays: Date[]; workingHours: { day: number; closed?: boolean; openTime?: string; closeTime?: string }[] };
type SlotHours = { startTime?: string; endTime?: string };

function branchHoursOn(date: Date, branch: BranchHours) {
  const weekday = new Date(indiaDay(date) + 'T12:00:00Z').getUTCDay();
  return branch.workingHours.find(item => item.day === weekday);
}

function slotWithinHours(date: Date, branch: BranchHours, slot?: SlotHours) {
  if (!branch.workingHours.length) return true;
  const hours = branchHoursOn(date, branch);
  if (!hours?.openTime || !hours.closeTime) return false;
  const start = slot?.startTime;
  const end = slot?.endTime;
  return Boolean(start && end && start < end && start >= hours.openTime && end <= hours.closeTime);
}

function branchOpenInIndia(date: Date, branch: BranchHours) {
  const day = indiaDay(date);
  if (branch.holidays.some(holiday => indiaDay(holiday) === day)) return false;
  if (!branch.workingHours.length) return true;
  const rule = branchHoursOn(date, branch);
  return Boolean(rule && !rule.closed && rule.openTime && rule.closeTime);
}

function slotHasStarted(date: Date, startTime?: string) {
  if (!startTime || !/^\d{2}:\d{2}$/.test(startTime)) return false;
  return new Date(`${indiaDay(date)}T${startTime}:00+05:30`).getTime() <= Date.now();
}

export interface SlotAvailability {
  key: string;
  label: string;
  startTime?: string;
  endTime?: string;
  capacity: number;
  booked: number;
  remaining: number;
  available: boolean;
}

interface DaySlot { key: string; label: string; startTime?: string; endTime?: string }
type SlotBranch = BranchHours & { slotMinutes?: number | null };

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function to12h(m: number) {
  const h = Math.floor(m / 60) % 24;
  const mm = m % 60;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Windows of [minutes] cut from the branch's opening hours that day. */
export function slotsFromHours(openTime: string, closeTime: string, minutes: number): DaySlot[] {
  const open = toMinutes(openTime);
  const close = toMinutes(closeTime);
  const out: DaySlot[] = [];
  for (let start = open; start < close; start += minutes) {
    const end = Math.min(start + minutes, close);
    // A short leftover at closing time isn't worth a visit.
    if (end - start < Math.min(60, minutes)) break;
    out.push({ key: `${toHHMM(start).replace(':', '')}-${toHHMM(end).replace(':', '')}`, label: `${to12h(start)} – ${to12h(end)}`, startTime: toHHMM(start), endTime: toHHMM(end) });
  }
  return out;
}

const DEFAULT_SLOT_MINUTES = 120;

/**
 * The slots a branch offers on a day. With a slot length set on the branch,
 * they're cut from its working hours. Otherwise the Masters → Appointment
 * Slots list is used; if none of those fit the branch's hours (e.g. a plain
 * "Morning"/"Evening" with no times), 2-hour windows from the hours instead,
 * so customers are never left with nothing to pick.
 */
async function slotsForDay(branch: SlotBranch, date: Date, session?: ClientSession): Promise<DaySlot[]> {
  const hours = branch.workingHours.length ? branchHoursOn(date, branch) : undefined;
  const hasHours = Boolean(hours?.openTime && hours.closeTime && !hours.closed);
  if (hasHours && branch.slotMinutes) return slotsFromHours(hours!.openTime!, hours!.closeTime!, branch.slotMinutes);

  const masters = await MasterModel.find({ masterType: 'APPOINTMENT_SLOT', active: true }).sort({ sortOrder: 1 }).session(session ?? null);
  const fromMasters: DaySlot[] = masters.map((m) => ({
    key: m.key,
    label: m.label,
    startTime: (m.meta as SlotHours | undefined)?.startTime,
    endTime: (m.meta as SlotHours | undefined)?.endTime,
  }));
  if (hasHours && !fromMasters.some((m) => slotWithinHours(date, branch, m))) {
    return slotsFromHours(hours!.openTime!, hours!.closeTime!, DEFAULT_SLOT_MINUTES);
  }
  return fromMasters;
}

export async function getAppointmentSlots(branchId: string, date: Date): Promise<{ dayClosed: boolean; slots: SlotAvailability[] }> {
  const branch = await BranchModel.findById(branchId);
  if (!branch || !branch.active) throw new NotFoundError('Branch not found');

  if (indiaDay(date) < indiaDay(new Date()) || !branchOpenInIndia(date, branch)) {
    return { dayClosed: true, slots: [] };
  }

  const daySlots = await slotsForDay(branch, date);
  const { start, end } = dayRange(date);

  const counts = await ServiceRequestModel.aggregate<{ _id: string; count: number }>([
    { $match: { branchId: branch._id, scheduledDate: { $gte: start, $lt: end }, scheduledSlot: { $ne: null }, status: { $ne: 'CANCELLED' } } },
    { $group: { _id: '$scheduledSlot', count: { $sum: 1 } } },
  ]);
  const bookedByLabel = new Map(counts.map((c) => [c._id, c.count]));

  const capacity = branch.dailyCapacityPerSlot;
  const slots: SlotAvailability[] = daySlots.map((m) => {
    const booked = bookedByLabel.get(m.label) ?? 0;
    const remaining = Math.max(0, capacity - booked);
    return {
      key: m.key,
      label: m.label,
      startTime: m.startTime,
      endTime: m.endTime,
      capacity,
      booked,
      remaining,
      available: remaining > 0 && slotWithinHours(date, branch, m) && !slotHasStarted(date, m.startTime),
    };
  });

  return { dayClosed: false, slots };
}

// Re-checked server-side at write time (service-request creation and
// reschedule) — the listing above is advisory for the client's UI, this is
// the actual enforcement point that closes the race between two customers
// booking the same last-open slot.
export async function assertSlotAvailable(branchId: string, date: Date, slotLabel: string, excludeId?: string, session?: ClientSession): Promise<void> {
  const branch = session ? await BranchModel.findOneAndUpdate({ _id: branchId, active: true }, { $inc: { schedulingVersion: 1 } }, { new: true, session }) : await BranchModel.findById(branchId);
  if (!branch || !branch.active) throw new NotFoundError('Active branch not found');
  if (indiaDay(date) < indiaDay(new Date())) throw new ConflictError('Choose today or a future date', 'PAST_DATE');
  const master = (await slotsForDay(branch, date, session)).find((slot) => slot.label === slotLabel);
  if (!master) throw new ConflictError('Choose an available appointment slot', 'INVALID_SLOT');
  if (slotHasStarted(date, master.startTime)) throw new ConflictError('This time slot has already started', 'SLOT_PAST');

  if (!branchOpenInIndia(date, branch)) {
    throw new ConflictError('This branch is closed on the selected date', 'SLOT_DAY_CLOSED');
  }

  if (!slotWithinHours(date, branch, master)) {
    throw new ConflictError('Choose a slot within branch working hours', 'SLOT_OUTSIDE_HOURS');
  }

  const { start, end } = dayRange(date);
  const booked = await ServiceRequestModel.countDocuments({
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    branchId: branch._id,
    scheduledDate: { $gte: start, $lt: end },
    scheduledSlot: slotLabel,
    status: { $ne: 'CANCELLED' },
  }).session(session ?? null);

  if (booked >= branch.dailyCapacityPerSlot) {
    throw new ConflictError('This time slot is fully booked, please pick another', 'SLOT_FULL');
  }
}
