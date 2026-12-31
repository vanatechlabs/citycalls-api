import { ClientSession } from 'mongoose';
import { NotFoundError } from '../../lib/errors';
import { BranchModel } from '../organization/organization.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { businessCategoryOfService } from '../skills/businessCategory';
import { BookingFacts, checkDay, Exclusions, requireSlot, slotsForBooking } from '../time-slots/slotAvailability';
import { sameLabel, toIndiaDay } from '../time-slots/slotTime';
import type { SlotReason } from '../time-slots/timeSlots.types';

// A branch's bookable times on a day, for the apps and the CRM. The rules
// themselves live in modules/time-slots (Masters → Time Slots).
export { slotsFromHours } from '../time-slots/slotTime';

export interface SlotAvailability {
  key: string;
  label: string;
  startTime?: string;
  endTime?: string;
  capacity: number;
  booked: number;
  remaining: number;
  available: boolean;
  /** Why it can't be booked; null when it can. */
  reason: SlotReason | null;
}

/** What a booking is about, when the caller knows it. Everything is optional, older callers send none of it. */
export interface SlotContext {
  serviceId?: string;
  pincode?: string;
  /** The website or phone call being turned into this job: it already holds the place. */
  registrationId?: string;
}

export interface SlotListOptions extends SlotContext {
  /** The caller can explain every reason. Without it, only full slots are listed as unavailable. */
  reasons?: boolean;
  /** The job being rescheduled, so it doesn't count against itself. */
  serviceRequestId?: string;
}

/** What we can tell from an existing job, with anything the caller says on top. */
async function describeBooking(context: SlotContext, serviceRequestId?: string, session?: ClientSession) {
  const job = serviceRequestId
    ? await ServiceRequestModel.findById(serviceRequestId).select('serviceId registrationId scheduledDate scheduledSlot addressSnapshot.pinCode').session(session ?? null).lean()
    : null;
  const serviceId = context.serviceId ?? (job ? String(job.serviceId) : undefined);
  const businessCategory = serviceId ? await businessCategoryOfService(serviceId) : null;
  const facts: BookingFacts = {
    ...(serviceId ? { serviceId } : {}),
    ...(businessCategory ? { businessCategory } : {}),
    pincode: context.pincode ?? job?.addressSnapshot?.pinCode,
  };
  const exclude: Exclusions = { serviceRequestId: job ? serviceRequestId : undefined, registrationId: context.registrationId ?? job?.registrationId?.toString() };
  return { facts, exclude, job };
}

export async function getAppointmentSlots(branchId: string, date: Date, options: SlotListOptions = {}): Promise<{ dayClosed: boolean; slots: SlotAvailability[] }> {
  const branch = await BranchModel.findById(branchId);
  if (!branch || !branch.active) throw new NotFoundError('Branch not found');
  const day = toIndiaDay(date);
  if (day < toIndiaDay(new Date())) return { dayClosed: true, slots: [] };

  const { facts, exclude } = await describeBooking(options, options.serviceRequestId);
  const { closed, checked } = await checkDay(branch, day, { exclude });
  if (closed) return { dayClosed: true, slots: [] };
  const offered = new Set(slotsForBooking(checked.map((row) => row.slot), facts));
  const slots = checked
    .filter((row) => offered.has(row.slot))
    // App versions before "reasons" print "Full" on anything unavailable, so
    // they only get to see slots that really are full.
    .filter((row) => options.reasons || !row.reason || row.reason === 'FULL')
    .map(({ slot, capacity, booked, reason }): SlotAvailability => ({
      key: slot.key,
      label: slot.label,
      startTime: slot.startTime,
      endTime: slot.endTime,
      capacity,
      booked,
      remaining: Math.max(0, capacity - booked),
      available: !reason,
      reason,
    }));
  return { dayClosed: false, slots };
}

// Re-checked server-side at write time (service-request creation and
// reschedule) — the listing above is advisory for the client's UI, this is
// the actual enforcement point that closes the race between two customers
// booking the same last-open slot.
export async function assertSlotAvailable(branchId: string, date: Date, slotLabel: string, excludeId?: string, session?: ClientSession, context: SlotContext = {}): Promise<void> {
  const branch = session ? await BranchModel.findOneAndUpdate({ _id: branchId, active: true }, { $inc: { schedulingVersion: 1 } }, { new: true, session }) : await BranchModel.findById(branchId);
  if (!branch || !branch.active) throw new NotFoundError('Active branch not found');
  const day = toIndiaDay(date);
  const { facts, exclude, job } = await describeBooking(context, excludeId, session);
  const alreadyPromised = Boolean(job?.scheduledDate && job.scheduledSlot && toIndiaDay(job.scheduledDate) === day && sameLabel(job.scheduledSlot) === sameLabel(slotLabel));
  await requireSlot(branch, { day, label: slotLabel, facts, exclude, alreadyPromised, session });
}
