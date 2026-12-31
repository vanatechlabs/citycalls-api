import { MasterModel } from '../modules/config/master.model';
import { BranchModel } from '../modules/organization/organization.model';
import { RegistrationModel } from '../modules/registrations/registration.model';
import { ServiceRequestModel } from '../modules/service-requests/serviceRequests.model';
import { isTime, timesFromLabel } from '../modules/time-slots/slotTime';
import type { Migration } from './runner';

type Times = { startTime?: unknown; endTime?: unknown } | null | undefined;
const timesOf = (meta: unknown) => {
  const { startTime, endTime } = (meta as Times) ?? {};
  return isTime(startTime) && isTime(endTime) ? { startTime, endTime } : null;
};

/**
 * Until now a slot outside a branch's opening hours was never bookable, and a
 * branch where no slot fitted got 2-hour windows cut from its hours instead.
 * The slot list now decides by itself, so those branches get that window
 * length written down (the setting the Branches page already has) and keep
 * the times their customers see today.
 */
async function moveToTimeSlots() {
  const masters = await MasterModel.find({ masterType: 'APPOINTMENT_SLOT' }).lean();
  const timed = masters.filter((m) => m.active !== false).flatMap((m) => timesOf(m.meta) ?? []);
  const untimed = masters.flatMap((m) => {
    const times = timesOf(m.meta) ? null : timesFromLabel(m.label);
    return times ? [{ master: m, times }] : [];
  });
  const listDecides = timed.length > 0 || untimed.some(({ master }) => master.active !== false);

  const keptTwoHourWindows: string[] = [];
  const nowOffersMoreTimes: string[] = [];
  if (listDecides) {
    const branches = await BranchModel.find({ slotMinutes: null, 'workingHours.0': { $exists: true } }).select('name workingHours').lean();
    for (const branch of branches) {
      const openDays = branch.workingHours.filter((h) => !h.closed && h.openTime && h.closeTime);
      const fitting = openDays.map((day) => timed.filter((slot) => slot.startTime >= day.openTime && slot.endTime <= day.closeTime).length);
      if (openDays.length && fitting.every((count) => count === 0)) {
        const { modifiedCount } = await BranchModel.updateOne({ _id: branch._id, slotMinutes: null }, { $set: { slotMinutes: 120 } });
        if (modifiedCount) keptTwoHourWindows.push(branch.name);
      } else if (fitting.some((count) => count < timed.length)) {
        nowOffersMoreTimes.push(branch.name);
      }
    }
  }

  // "09:00 AM - 11:00 AM" typed as a name only: the same times, where the rules can read them.
  let timesFilled = 0;
  for (const { master, times } of untimed) {
    const { modifiedCount } = await MasterModel.updateOne(
      { _id: master._id, 'meta.startTime': { $exists: false } },
      { $set: master.meta ? { 'meta.startTime': times.startTime, 'meta.endTime': times.endTime } : { meta: times } },
    );
    timesFilled += modifiedCount;
  }

  // Counting a day's bookings happens on every slot list and every booking.
  await RegistrationModel.collection.createIndex({ preferredDate: 1, pincode: 1 });
  await ServiceRequestModel.collection.createIndex({ branchId: 1, scheduledDate: 1 });
  return { keptTwoHourWindows, nowOffersMoreTimes, timesFilled };
}

export const customerAppMigrations: Migration[] = [
  { id: '2026-12-31-time-slots', description: 'Booking times follow Masters → Time Slots; branches that had their own windows keep them', up: moveToTimeSlots },
];
