import { z } from 'zod';
import { toMinutes } from '../time-slots/slotTime';
import { DISPATCH_MODES } from './dispatchSettings';

const id = z.string().regex(/^[a-f0-9]{24}$/i);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Write the time as HH:MM');
const minutes = (min: number, max: number) => z.number().int().min(min).max(max);
const weight = z.number().int().min(0).max(100);

const exceptionSchema = z.object({
  serviceId: id.optional(),
  businessCategory: z.string().trim().min(1).max(80).optional(),
  mode: z.enum(DISPATCH_MODES).optional(),
  delayMinutes: minutes(0, 24 * 60).optional(),
}).refine((o) => Boolean(o.serviceId) !== Boolean(o.businessCategory), { message: 'Choose one service or one category' })
  .refine((o) => o.mode !== undefined || o.delayMinutes !== undefined, { message: 'Say what is different for it' });

export const dispatchSettingsSchema = z.object({
  mode: z.enum(DISPATCH_MODES),
  delayMinutes: minutes(0, 24 * 60),
  retryMinutes: minutes(1, 24 * 60),
  maxAttempts: minutes(1, 500),
  escalateAfterAttempts: minutes(1, 500),
  workingHours: z.object({ enabled: z.boolean(), start: time, end: time, days: z.array(z.number().int().min(0).max(6)).max(7) })
    .refine((h) => toMinutes(h.start) < toMinutes(h.end), { message: 'The end must be later than the start', path: ['end'] }),
  weights: z.object({ skill: weight, location: weight, availability: weight, workload: weight, performance: weight })
    .refine((w) => Object.values(w).some((n) => n > 0), { message: 'At least one point must count' }),
  serviceOverrides: z.array(exceptionSchema).max(200)
    .refine((list) => new Set(list.map((o) => o.serviceId ?? o.businessCategory)).size === list.length, { message: 'There are two rules for the same service or category' }),
  version: z.number().int().min(0),
}).refine((s) => s.escalateAfterAttempts <= s.maxAttempts, { message: 'Tell the office before the last try, not after it', path: ['escalateAfterAttempts'] });

export const queueQuerySchema = z.object({ serviceRequestId: id.optional() });
export const attemptsQuerySchema = z.object({ serviceRequestId: id });
export const recommendationsQuerySchema = z.object({ includeIneligible: z.enum(['true', 'false']).optional(), branchId: id.optional() });
export const jobParams = z.object({ serviceRequestId: id });
export const requestParams = z.object({ id });
