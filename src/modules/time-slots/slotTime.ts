import { indiaDay } from '../../lib/indiaDate';

// Reading, writing and comparing visit times. A booking only stores the label
// it was made with ("10:00 AM - 12:00 PM"), so labels are also read back into
// a start and an end to find the slot an older booking belongs to.

export interface TimeWindow { startTime: string; endTime: string }

const DAY_MINUTES = 24 * 60;

export const isTime = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
export const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function to12h(m: number, pad: boolean) {
  const h = Math.floor(m / 60) % 24;
  const hour = String(h % 12 === 0 ? 12 : h % 12);
  return `${pad ? hour.padStart(2, '0') : hour}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "08:00 AM - 10:00 AM": the wording the slot list has always used. */
export const slotLabel = ({ startTime, endTime }: TimeWindow) => `${to12h(toMinutes(startTime), true)} - ${to12h(toMinutes(endTime), true)}`;

/** Same label however it was typed: spacing, capitals and the kind of dash don't matter. */
export const sameLabel = (value: string) => value.toLowerCase().replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').replace(/ ?- ?/g, '-').trim();

function readClock(text: string, fallbackMeridiem?: string): number | null {
  const match = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/.exec(text.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const meridiem = match[3] ?? fallbackMeridiem;
  if (minute > 59) return null;
  if (!meridiem) return match[2] && hour < 24 ? hour * 60 + minute : null;
  if (hour < 1 || hour > 12) return null;
  return (hour % 12) * 60 + minute + (meridiem === 'pm' ? 12 * 60 : 0);
}

/** Start and end from a label, or just the start for a single time ("01:30 PM"); null for words like "Morning". */
export function windowFromLabel(label: string): { start: number; end?: number } | null {
  const parts = sameLabel(label).replace(/\bto\b/g, '-').split('-').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 1) {
    const start = readClock(parts[0]);
    return start === null ? null : { start };
  }
  if (parts.length !== 2) return null;
  const end = readClock(parts[1]);
  // "9 - 11 AM": the first time borrows the second one's AM or PM.
  const start = readClock(parts[0], /(am|pm)$/.exec(parts[1])?.[1]);
  if (start === null || end === null || end <= start) return null;
  return { start, end };
}

/** The label's window as saved on a slot; null when the label doesn't say both times. */
export function timesFromLabel(label: string): TimeWindow | null {
  const window = windowFromLabel(label);
  return window?.end ? { startTime: toHHMM(window.start), endTime: toHHMM(window.end) } : null;
}

export interface NamedWindow extends TimeWindow { key: string; label: string }

/** Windows of [minutes] cut from a branch's opening hours. */
export function slotsFromHours(openTime: string, closeTime: string, minutes: number): NamedWindow[] {
  const open = toMinutes(openTime);
  const close = toMinutes(closeTime);
  const out: NamedWindow[] = [];
  for (let start = open; start < close; start += minutes) {
    const end = Math.min(start + minutes, close);
    // A short leftover at closing time isn't worth a visit.
    if (end - start < Math.min(60, minutes)) break;
    out.push({ key: `${toHHMM(start).replace(':', '')}-${toHHMM(end).replace(':', '')}`, label: `${to12h(start, false)} – ${to12h(end, false)}`, startTime: toHHMM(start), endTime: toHHMM(end) });
  }
  return out;
}

/** 0 = Sunday … 6 = Saturday, of an India calendar day (YYYY-MM-DD), whatever the server's timezone. */
export const weekdayOf = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

/** The moment a wall-clock time happens in India on that day. */
export const indiaMoment = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+05:30`);

/** When a slot runs that day; a slot without times ("Morning") takes the whole day. */
export function slotSpan(day: string, slot: Partial<TimeWindow>) {
  const dayStart = indiaMoment(day, '00:00');
  return {
    start: isTime(slot.startTime) ? indiaMoment(day, slot.startTime) : dayStart,
    end: isTime(slot.endTime) ? indiaMoment(day, slot.endTime) : new Date(dayStart.getTime() + DAY_MINUTES * 60_000),
  };
}

/** A day given as YYYY-MM-DD or as a moment, as the India calendar day it falls on. */
export function toIndiaDay(date: Date | string): string {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : indiaDay(new Date(date));
}
