import { z } from 'zod';
import { isTime, toMinutes } from './slotTime';

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const time = z.string().refine(isTime, 'Use a time like 09:00');
const label = z.string().trim().min(1, 'Give the slot a name').max(40, 'Use at most 40 characters');
const list = <T extends z.ZodTypeAny>(item: T, max: number) => z.array(item).max(max).transform((values) => [...new Set(values as unknown[])] as z.infer<T>[]);

const fields = {
  // Left out, it is made from the times: "08:00 AM - 10:00 AM".
  label: label.optional(),
  startTime: time,
  endTime: time,
  order: z.number().int().min(0).max(999).optional(),
  active: z.boolean().optional(),
  // null = as many as the branch takes per slot (Organisation → Branches).
  capacity: z.number().int().min(1, 'At least 1 place').max(500).nullable().optional(),
  weekdays: list(z.number().int().min(0).max(6), 7).optional(),
  businessCategories: list(z.string().trim().min(1).max(60), 30).optional(),
  serviceIds: list(id, 100).optional(),
  branchIds: list(id, 100).optional(),
  pincodes: list(z.string().trim().regex(/^\d{6}$/, 'Pincodes have 6 digits'), 300).optional(),
  cutoffMinutes: z.number().int().min(0).max(7 * 24 * 60, 'At most 7 days').optional(),
};

const forwards = (slot: { startTime?: string; endTime?: string }) => !slot.startTime || !slot.endTime || toMinutes(slot.startTime) < toMinutes(slot.endTime);
const forwardsMessage = { message: 'The end time must be after the start time', path: ['endTime'] };

export const createTimeSlotSchema = z.object(fields).strict().refine(forwards, forwardsMessage);
export const updateTimeSlotSchema = z.object({ ...fields, startTime: time.optional(), endTime: time.optional() }).strict()
  .refine(forwards, forwardsMessage)
  .refine((slot) => Object.keys(slot).length > 0, 'Nothing to change');
export type TimeSlotInput = z.infer<typeof updateTimeSlotSchema>;

export const reorderSchema = z.object({ ids: z.array(id).min(1).max(200) }).strict()
  .refine((body) => new Set(body.ids).size === body.ids.length, { message: 'A time slot is listed twice', path: ['ids'] });

export const createBlockSchema = z.object({
  reason: z.string().trim().min(3, 'Write why it is closed').max(200),
  // Left out = from now.
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date(),
  branchIds: list(id, 100).default([]),
}).strict()
  .refine((block) => block.endsAt > (block.startsAt ?? new Date()), { message: 'The end must be after the start, and not in the past', path: ['endsAt'] });
export type BlockInput = z.infer<typeof createBlockSchema>;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD').refine((value) => {
  // JavaScript reads 31 February as 3 March.
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}, 'Not a real date');

export const slotIdSchema = z.object({ id });
export const slotBlockIdSchema = z.object({ id, blockId: z.string().regex(/^[a-f\d-]{8,40}$/i, 'Invalid id') });
export const usageQuerySchema = z.object({ date: day, branchId: id.optional() });
export const publicTimeSlotsQuerySchema = z.object({
  date: day,
  pincode: z.string().regex(/^\d{6}$/, 'Pincode must be 6 digits').optional(),
  serviceId: id.optional(),
  businessCategory: z.string().trim().max(60).optional(),
  // The website's own words for a service that isn't in the catalogue.
  serviceCategory: z.string().trim().max(120).optional(),
  serviceName: z.string().trim().max(150).optional(),
});
