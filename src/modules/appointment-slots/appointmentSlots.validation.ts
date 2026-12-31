import { z } from 'zod';

const id = z.string().regex(/^[a-f\d]{24}$/i);

export const listAppointmentSlotsQuerySchema = z.object({
  branchId: z.string().min(1),
  date: z.coerce.date(),
  // Everything below is optional: released apps send only the two above.
  // reasons=1: "I can show why a slot is closed, send those too."
  reasons: z.enum(['0', '1', 'true', 'false']).optional().transform((value) => value === '1' || value === 'true'),
  serviceId: id.optional(),
  pincode: z.string().regex(/^\d{6}$/).optional(),
  serviceRequestId: id.optional(),
  // The phone call being turned into a job: its own place doesn't count against it.
  registrationId: id.optional(),
});
