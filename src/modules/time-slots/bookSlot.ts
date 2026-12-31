import mongoose, { ClientSession, Types } from 'mongoose';
import { BranchModel } from '../organization/organization.model';
import { businessCategoryOfService } from '../skills/businessCategory';
import { BookingFacts, branchForPincode, callCategory, checkDay, checkWithoutBranch, loadTimeSlots, requireSlot, requireSlotWithoutBranch, SlotBranch, slotsForBooking } from './slotAvailability';
import { toIndiaDay } from './slotTime';
import type { SlotReason, TimeSlot } from './timeSlots.types';

// Slots for bookings that only know a pincode (website and phone calls).

export interface BookableQuery {
  /** YYYY-MM-DD, or any moment on that India day. */
  date: Date | string;
  pincode?: string;
  /** A catalogue service; website services are described by serviceCategory/serviceName instead. */
  serviceId?: string;
  businessCategory?: string;
  serviceCategory?: string;
  serviceName?: string;
}
export interface BookSlotInput extends BookableQuery {
  slot: string;
  /** The call being edited or turned into a job: it doesn't compete with itself. */
  excludeRegistrationId?: string;
}

async function factsOf(query: BookableQuery): Promise<BookingFacts> {
  const fromService = query.serviceId && Types.ObjectId.isValid(query.serviceId) ? await businessCategoryOfService(query.serviceId) : null;
  const businessCategory = fromService ?? query.businessCategory ?? (query.serviceCategory || query.serviceName ? callCategory(query) : undefined);
  return { ...(fromService ? { serviceId: query.serviceId } : {}), ...(businessCategory ? { businessCategory } : {}), ...(query.pincode ? { pincode: query.pincode } : {}) };
}

/**
 * Throws a 409 with a plain message when a website or phone booking can't have
 * this time. To make sure the last place is only sold once, save the booking
 * with the same `session` (or use withBookedSlot, which does both).
 */
export async function assertSlotBookable(input: BookSlotInput, session?: ClientSession): Promise<{ branchId: string | null; label: string }> {
  const facts = await factsOf(input);
  const day = toIndiaDay(input.date);
  const branch = input.pincode ? await branchForPincode(input.pincode, facts.businessCategory) : null;
  if (!branch) {
    const slot = requireSlotWithoutBranch(await checkWithoutBranch(day), input.slot, facts);
    return { branchId: null, label: slot.label };
  }
  // Every booking at a branch touches this counter first, so two bookings of
  // the last place can't both be saved: the second one starts again and sees it taken.
  if (session) await BranchModel.updateOne({ _id: branch._id }, { $inc: { schedulingVersion: 1 } }, { session });
  const slot = await requireSlot(branch, { day, label: input.slot, facts, exclude: { registrationId: input.excludeRegistrationId }, inside: true, session });
  return { branchId: branch.id as string, label: slot?.label ?? input.slot };
}

/** Checks the slot and saves the booking as one step. `save` must write with the session it is given. */
export async function withBookedSlot<T>(input: BookSlotInput, save: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      await assertSlotBookable(input, session);
      return save(session);
    });
  } finally {
    await session.endSession();
  }
}

export interface PublicSlot { key: string; label: string; startTime?: string; endTime?: string; available: boolean; reason: SlotReason | null }

const publicSlot = (slot: TimeSlot, reason: SlotReason | null): PublicSlot => ({ key: slot.key, label: slot.label, startTime: slot.startTime, endTime: slot.endTime, available: !reason, reason });

async function branchSlots(branch: SlotBranch, day: string, facts: BookingFacts) {
  const { closed, checked } = await checkDay(branch, day);
  const shown = new Set(slotsForBooking(checked.map((row) => row.slot), facts));
  return { dayClosed: Boolean(closed), slots: checked.filter((row) => shown.has(row.slot)).map((row) => publicSlot(row.slot, row.reason)) };
}

/** Times the website can offer. Never says how many places are left, only whether one is. */
export async function publicTimeSlots(query: BookableQuery): Promise<{ date: string; dayClosed: boolean; slots: PublicSlot[] }> {
  const day = toIndiaDay(query.date);
  if (day < toIndiaDay(new Date())) return { date: day, dayClosed: true, slots: [] };
  const facts = await factsOf(query);
  if (query.pincode) {
    const branch = await branchForPincode(query.pincode, facts.businessCategory);
    if (branch) return { date: day, ...await branchSlots(branch, day, facts) };
  } else {
    // Before the customer gives a pincode, a time is open while any branch can still take it.
    const branches = await BranchModel.find({ active: true }).sort({ _id: 1 }).limit(50);
    if (branches.length) {
      const days = await Promise.all(branches.map((branch) => branchSlots(branch, day, facts)));
      const merged = new Map<string, PublicSlot>();
      for (const slot of days.flatMap((row) => row.slots)) {
        const seen = merged.get(slot.label);
        if (!seen || (!seen.available && slot.available)) merged.set(slot.label, slot);
      }
      // In the office's own order, as everywhere else.
      const order = (await loadTimeSlots()).map((slot) => slot.label);
      const slots = [...merged.values()].sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
      return { date: day, dayClosed: days.every((row) => row.dayClosed), slots };
    }
  }
  const rows = await checkWithoutBranch(day);
  const shown = new Set(slotsForBooking(rows.map((row) => row.slot), facts));
  return { date: day, dayClosed: false, slots: rows.filter((row) => shown.has(row.slot)).map((row) => publicSlot(row.slot, row.reason)) };
}
