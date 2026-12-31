import { z } from 'zod';
import { BANK_CHANGE_STATUSES } from './bankChange.model';
import { objectId } from './partner.validation';
import { isMasked } from './partnerIdentity';

const accountNumber = z.string().transform((v) => v.replace(/[\s-]/g, ''));
const rest = {
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z\d]{6}$/, 'IFSC looks wrong. It should look like HDFC0001234'),
  accountHolderName: z.string().trim().min(2, 'Enter the name on the account').max(100),
};
const isAccount = (v: string) => /^\d{9,18}$/.test(v);
const WRONG = 'Enter the full account number (9 to 18 digits)';

export const ownBankDetailsSchema = z.object({
  accountNumber: accountNumber.refine(isAccount, WRONG),
  ...rest,
  otp: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code'),
});

/** The vendor form of the office shows the masked number and sends it back as it was. */
export const officeBankDetails = z.object({ accountNumber: accountNumber.refine((v) => isAccount(v) || isMasked(v), WRONG), ...rest });
export type BankDetailsInput = z.infer<typeof officeBankDetails>;

export const listBankChangesSchema = z.object({
  status: z.enum(BANK_CHANGE_STATUSES).optional(),
  vendorId: objectId.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const approveBankChangeSchema = z.object({ note: z.string().trim().max(300).optional() });
export const rejectBankChangeSchema = z.object({ note: z.string().trim().min(3, 'Say why, so the vendor can correct it').max(300) });
