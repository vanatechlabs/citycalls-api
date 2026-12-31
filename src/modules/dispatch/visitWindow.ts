import { indiaDayRange } from '../../lib/indiaDate';
import { loadTimeSlots } from '../time-slots/slotAvailability';
import { indiaMoment, sameLabel, toIndiaDay, windowFromLabel } from '../time-slots/slotTime';

// The booked slot as real moments. A booking stores only the slot's label
// ("10:00 AM - 12:00 PM"); names such as "Morning" get their hours from
// Masters → Time Slots.

export interface VisitWindow { slotStartAt?: Date; slotEndAt?: Date }

const DEFAULT_VISIT_MINUTES = 120;
const at = (day: string, minutes: number) => new Date(indiaMoment(day, '00:00').getTime() + minutes * 60_000);

/** What the label alone says; null when it has to be looked up. */
export function windowFromText(date: Date, label: string): VisitWindow | null {
  const text = windowFromLabel(label);
  if (!text) return null;
  const day = toIndiaDay(date);
  return { slotStartAt: at(day, text.start), slotEndAt: at(day, text.end ?? text.start + DEFAULT_VISIT_MINUTES) };
}

/** Empty when no day or no real time is known, which means "some time that day". */
export async function visitWindow(date?: Date | null, label?: string | null): Promise<VisitWindow> {
  if (!date || !label) return {};
  const fromText = windowFromText(date, label);
  if (fromText) return fromText;
  const wanted = sameLabel(label);
  const slot = (await loadTimeSlots()).find((s) => sameLabel(s.label) === wanted || s.key.toLowerCase() === wanted || s.aliases.some((a) => sameLabel(a) === wanted));
  if (!slot?.startTime || !slot.endTime) return {};
  const day = toIndiaDay(date);
  return { slotStartAt: indiaMoment(day, slot.startTime), slotEndAt: indiaMoment(day, slot.endTime) };
}

/** The India day a job is for; a job without a date counts as today's. */
export const visitDay = (date?: Date | null, now = new Date()) => indiaDayRange(date ?? now);
