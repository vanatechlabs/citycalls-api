import { indiaMoment, toIndiaDay, toMinutes, weekdayOf } from '../time-slots/slotTime';

// The hours in which jobs are handed out by themselves, and in which the
// clock for accepting a job of a later day runs. India time throughout.

export interface OfficeHours {
  enabled: boolean;
  /** "HH:mm" */
  start: string;
  end: string;
  /** 0 = Sunday; empty = every day. */
  days: number[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

const usable = (hours: OfficeHours) => hours.enabled && toMinutes(hours.end) > toMinutes(hours.start);

function openingOn(day: string, hours: OfficeHours) {
  if (hours.days.length && !hours.days.includes(weekdayOf(day))) return null;
  return { start: indiaMoment(day, hours.start), end: indiaMoment(day, hours.end) };
}

/** `at` itself when the office is open then, otherwise the next opening time. */
export function nextOpenMoment(at: Date, hours: OfficeHours): Date {
  if (!usable(hours)) return at;
  // A week ahead always holds an open day, unless no real day is ticked.
  for (let i = 0; i <= 7; i++) {
    const opening = openingOn(toIndiaDay(new Date(at.getTime() + i * DAY_MS)), hours);
    if (!opening || at >= opening.end) continue;
    return at > opening.start ? at : opening.start;
  }
  return at;
}

export const isOpenAt = (at: Date, hours: OfficeHours) => nextOpenMoment(at, hours).getTime() === at.getTime();

/** `minutes` of open time after `from`: 15 minutes given at 20:55 end at 08:10 when the day runs 08:00 to 21:00. */
export function addOpenMinutes(from: Date, minutes: number, hours: OfficeHours): Date {
  let left = minutes * 60_000;
  let cursor = from;
  if (!usable(hours)) return new Date(cursor.getTime() + left);
  for (let i = 0; i < 60; i++) {
    cursor = nextOpenMoment(cursor, hours);
    const opening = openingOn(toIndiaDay(cursor), hours);
    if (!opening) break;
    const available = opening.end.getTime() - cursor.getTime();
    if (left <= available) break;
    left -= available;
    cursor = opening.end;
  }
  return new Date(cursor.getTime() + left);
}
