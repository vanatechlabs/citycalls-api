import { indiaDay } from '../../lib/indiaDate';
import { cachedAcceptMinutes } from '../vendor-app/vendorAppConfig';
import { addOpenMinutes, OfficeHours } from './officeHours';

/** Statuses that still wait for the field assignee's answer. */
export const AWAITING_ACCEPT = ['ASSIGNED_TO_EMPLOYEE', 'ASSIGNED_TO_VENDOR'] as const;

/**
 * Minutes a field assignee has to accept: the office's value from Vendor App
 * settings, else env JOB_ACCEPT_MINUTES, else 15.
 */
export function acceptWindowMinutes(): number {
  const fromOffice = cachedAcceptMinutes();
  if (fromOffice && fromOffice >= 1) return Math.min(fromOffice, 24 * 60);
  const n = Number(process.env.JOB_ACCEPT_MINUTES);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 24 * 60) : 15;
}

export function acceptDueFrom(now = new Date()): Date {
  return new Date(now.getTime() + acceptWindowMinutes() * 60_000);
}

/**
 * When a job must be accepted by. For a visit on a later day the clock only
 * runs in the daytime: a job for Friday handed out on Thursday evening isn't
 * lost because the technician was asleep. Today's jobs keep the plain window.
 */
export function acceptDueFor(job: { scheduledDate?: Date | null }, hours: OfficeHours, now = new Date()): Date {
  const later = job.scheduledDate && indiaDay(job.scheduledDate) > indiaDay(now);
  return later ? addOpenMinutes(now, acceptWindowMinutes(), { ...hours, enabled: true }) : acceptDueFrom(now);
}
