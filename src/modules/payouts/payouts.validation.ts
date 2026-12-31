import { z } from 'zod';
import { Types } from 'mongoose';
import { indiaDay } from '../../lib/indiaDate';
import { PAYOUT_STATES } from './payouts.service';

const recordId = z.string().refine((value) => Types.ObjectId.isValid(value), 'Invalid id');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31').refine((value) => !Number.isNaN(new Date(`${value}T00:00:00+05:30`).getTime()), 'Not a real date');
const reason = z.string().trim().min(3, 'Write a short reason').max(500);
const inOrder = { check: (value: { from?: string; to?: string }) => !value.from || !value.to || value.from <= value.to, message: { message: 'The end date is before the start date', path: ['to'] } };

const filters = {
  q: z.string().trim().max(100).optional(),
  state: z.enum(PAYOUT_STATES).optional(),
  vendorId: recordId.optional(),
  businessCategory: z.string().trim().max(60).optional(),
  from: day.optional(),
  to: day.optional(),
};

export const listPayoutsQuerySchema = z.object({
  ...filters,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).refine(inOrder.check, inOrder.message);

export const payoutSummaryQuerySchema = z.object({ q: filters.q, vendorId: filters.vendorId, businessCategory: filters.businessCategory });

export const exportPayoutsQuerySchema = z.object({ ...filters, accounts: z.enum(['masked', 'full']).default('masked') }).refine(inOrder.check, inOrder.message);

/** Without dates: this month so far. */
export const statementQuerySchema = z.object({ vendorId: recordId.optional(), from: day.optional(), to: day.optional() })
  .transform((value) => ({ ...value, from: value.from ?? `${(value.to ?? indiaDay(new Date())).slice(0, 7)}-01`, to: value.to ?? indiaDay(new Date()) }))
  .refine(inOrder.check, inOrder.message);

const adjustment = {
  type: z.enum(['BONUS', 'DEDUCTION', 'CORRECTION']),
  // Rupees with paise. A bonus or deduction is typed as a plain amount; a
  // correction may go either way, so it carries its own sign.
  amount: z.number().refine((value) => value !== 0, 'Enter an amount').refine((value) => Math.abs(value) <= 1_000_000, 'That amount is too large').refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, 'Use at most two decimals'),
  reason,
  /** Made by the form when it opens: pressing Save twice makes one entry. */
  idempotencyKey: z.string().uuid(),
};
const signRule = {
  check: (value: { type: string; amount: number }) => value.type === 'CORRECTION' || value.amount > 0,
  message: { message: 'Type the amount without a minus', path: ['amount'] },
};

export const addAdjustmentSchema = z.object({
  ...adjustment,
  /** Put it on the vendor's next payout when this one is already paid or with the bank. */
  onNextPayout: z.boolean().default(false),
}).refine(signRule.check, signRule.message);

export const vendorAdjustmentSchema = z.object({ ...adjustment, vendorId: recordId }).refine(signRule.check, signRule.message);

export const reasonSchema = z.object({ reason });
export const releaseSchema = z.object({ note: z.string().trim().max(500).optional() });
export const payoutParamsSchema = z.object({ id: recordId });
