import { Types } from 'mongoose';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { openSecret, sealSecret } from '../../lib/secretBox';
import { checkOtp, sendOtp } from '../auth/otp.service';
import { UserModel } from '../users/users.model';
import { IVendor, VendorModel } from '../vendors/vendors.model';
import { BankChangeStatus, VendorBankChange, VendorBankChangeModel } from './bankChange.model';
import type { BankDetailsInput } from './bankChange.validation';
import { isMasked, maskAccount } from './partnerIdentity';

// Bank details of a vendor. The owner changes them in the Vendor app with an
// OTP; finance approves; only then is money sent to the new account.

type Bank = NonNullable<IVendor['bankDetails']>;
export const maskedBank = (bank?: Partial<Bank> | null) => (bank?.accountNumber
  ? { accountNumber: maskAccount(bank.accountNumber), ifsc: bank.ifsc ?? '', accountHolderName: bank.accountHolderName ?? '' }
  : null);

const log = (action: string, vendorId: unknown, user: AccessTokenPayload, newValue: Record<string, unknown>) =>
  logActivity({ entityType: 'VENDOR', entityId: String(vendorId), user, action, module: 'vendors', newValue });

async function vendorOf(id: string) {
  const vendor = Types.ObjectId.isValid(id) ? await VendorModel.findById(id).select('companyName bankDetails kyc.bank').lean() : null;
  if (!vendor) throw new NotFoundError('Vendor not found');
  return vendor;
}

const sameAccount = (a: Partial<Bank> | undefined, b: BankDetailsInput) =>
  !!a && a.accountNumber === b.accountNumber && a.ifsc === b.ifsc && (a.accountHolderName ?? '').trim() === b.accountHolderName;

// ─── The owner, in the Vendor app ───────────────────────────────────────────

const changeForOwner = (c: Pick<VendorBankChange, '_id' | 'accountMasked' | 'ifsc' | 'accountHolderName' | 'createdAt'>) =>
  ({ id: String(c._id), accountNumber: c.accountMasked, ifsc: c.ifsc, accountHolderName: c.accountHolderName, requestedAt: c.createdAt });

async function ownerMobile(user: AccessTokenPayload): Promise<string> {
  const owner = await UserModel.findById(user.sub).select('mobile').lean();
  if (!owner?.mobile) throw new NotFoundError('Your login was not found');
  return owner.mobile;
}

export async function getOwnBankDetails(user: AccessTokenPayload) {
  const [vendor, last, mobile] = await Promise.all([
    vendorOf(user.vendorId!),
    VendorBankChangeModel.findOne({ vendorId: user.vendorId, status: { $in: ['PENDING', 'REJECTED', 'APPROVED'] } }).sort({ createdAt: -1 }).lean(),
    ownerMobile(user),
  ]);
  const current = maskedBank(vendor.bankDetails);
  const check = vendor.kyc?.bank;
  return {
    current: current && { ...current, status: check?.status ?? 'PENDING', ...(check?.status === 'REJECTED' && check.note ? { note: check.note } : {}) },
    pending: last?.status === 'PENDING' ? changeForOwner(last) : null,
    // Only the latest answer matters: a rejection followed by an approval is history.
    rejected: last?.status === 'REJECTED' ? { ...changeForOwner(last), note: last.note ?? '', reviewedAt: last.reviewedAt } : null,
    /** Where the code will go. */
    otpMobile: `••••••${mobile.slice(-4)}`,
  };
}

export async function sendBankOtp(user: AccessTokenPayload) {
  const mobile = await ownerMobile(user);
  await sendOtp(mobile, 'BANK_CHANGE');
  return { otpMobile: `••••••${mobile.slice(-4)}` };
}

const OTP_PROBLEM = {
  EXPIRED: 'This code is no longer valid. Please ask for a new one.',
  TOO_MANY: 'Too many wrong codes. Please ask for a new one.',
  WRONG: 'The code is not correct. Please check it and try again.',
};

export async function requestOwnBankChange(user: AccessTokenPayload, { otp, ...details }: BankDetailsInput & { otp: string }) {
  const vendor = await vendorOf(user.vendorId!);
  // Before the code is used up.
  if (sameAccount(vendor.bankDetails, details)) throw new ConflictError('These are the bank details we already have.', 'BANK_DETAILS_SAME');
  const answer = await checkOtp(await ownerMobile(user), otp, 'BANK_CHANGE');
  // Not 401: the app would sign the owner out.
  if (answer !== 'OK') throw new ValidationError([{ field: 'otp', code: `OTP_${answer}`, message: OTP_PROBLEM[answer] }]);
  await addChange(vendor, details, 'PARTNER', user);
  return getOwnBankDetails(user);
}

// ─── Making and applying a change ───────────────────────────────────────────

type VendorBank = { _id: Types.ObjectId; bankDetails?: Partial<Bank> };

async function addChange(vendor: VendorBank, details: BankDetailsInput, source: 'PARTNER' | 'OFFICE', user: AccessTokenPayload, approved = false) {
  // A newer request takes the place of the one still waiting.
  await VendorBankChangeModel.updateMany({ vendorId: vendor._id, status: 'PENDING' }, { $set: { status: 'REPLACED' } });
  const previous = maskedBank(vendor.bankDetails);
  const me = new Types.ObjectId(user.sub);
  try {
    const change = await VendorBankChangeModel.create({
      vendorId: vendor._id, source, requestedBy: me,
      accountSealed: sealSecret(details.accountNumber), accountMasked: maskAccount(details.accountNumber), ifsc: details.ifsc, accountHolderName: details.accountHolderName,
      ...(previous ? { previous: { accountMasked: previous.accountNumber, ifsc: previous.ifsc, accountHolderName: previous.accountHolderName } } : {}),
      ...(approved ? { status: 'APPROVED', reviewedBy: me, reviewedAt: new Date() } : {}),
    });
    await log(approved ? 'VENDOR_BANK_DETAILS_CHANGED' : 'VENDOR_BANK_CHANGE_REQUESTED', vendor._id, user, { changeId: change.id, account: change.accountMasked, ifsc: change.ifsc, source });
    return change;
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new ConflictError('Another change of these bank details was just sent. Please look again.', 'BANK_CHANGE_PENDING');
    throw error;
  }
}

/**
 * Bank details typed on the vendor's page. Someone who may approve bank
 * changes saves them right away; for anyone else they wait for approval.
 */
export async function saveOfficeBankDetails(vendorId: string, input: BankDetailsInput, user: AccessTokenPayload, mayApprove: boolean): Promise<'SAME' | 'APPLIED' | 'PENDING'> {
  const vendor = await vendorOf(vendorId);
  const details = { ...input, accountNumber: isMasked(input.accountNumber) ? vendor.bankDetails?.accountNumber ?? '' : input.accountNumber };
  if (!details.accountNumber) throw new ValidationError([{ field: 'bankDetails.accountNumber', code: 'INVALID_ACCOUNT', message: 'Enter the full account number' }]);
  if (sameAccount(vendor.bankDetails, details)) return 'SAME';
  await addChange(vendor, details, 'OFFICE', user, mayApprove);
  if (!mayApprove) return 'PENDING';
  // A verified account must not stay verified when it becomes another one.
  const check = vendor.kyc?.bank ? { 'kyc.bank': { status: 'PENDING', note: 'Changed after review', at: new Date() } } : {};
  await VendorModel.updateOne({ _id: vendorId }, { $set: { bankDetails: details, ...check } });
  return 'APPLIED';
}

// ─── Finance ────────────────────────────────────────────────────────────────

const PEOPLE = [{ path: 'vendorId', select: 'companyName active' }, { path: 'requestedBy', select: 'name role' }, { path: 'reviewedBy', select: 'name' }];
type Populated = Omit<VendorBankChange, 'vendorId' | 'requestedBy' | 'reviewedBy'> & { vendorId: { _id: Types.ObjectId; companyName: string } | null; requestedBy: { name: string; role: string } | null; reviewedBy?: { name: string } | null };

const changeView = (c: Populated) => ({
  _id: String(c._id),
  vendor: c.vendorId ? { _id: String(c.vendorId._id), companyName: c.vendorId.companyName } : null,
  status: c.status,
  accountNumber: c.accountMasked,
  ifsc: c.ifsc,
  accountHolderName: c.accountHolderName,
  previous: c.previous?.accountMasked ? { accountNumber: c.previous.accountMasked, ifsc: c.previous.ifsc ?? '', accountHolderName: c.previous.accountHolderName ?? '' } : null,
  source: c.source,
  requestedBy: c.requestedBy ? { name: c.requestedBy.name } : null,
  requestedAt: c.createdAt,
  reviewedBy: c.reviewedBy ? { name: c.reviewedBy.name } : null,
  reviewedAt: c.reviewedAt ?? null,
  note: c.note ?? '',
});

export async function listBankChanges(params: { status?: BankChangeStatus; vendorId?: string; page: number; limit: number }) {
  const filter = { ...(params.status ? { status: params.status } : {}), ...(params.vendorId ? { vendorId: params.vendorId } : {}) };
  const [items, total, pending] = await Promise.all([
    VendorBankChangeModel.find(filter).sort({ createdAt: -1 }).skip((params.page - 1) * params.limit).limit(params.limit).populate(PEOPLE).lean(),
    VendorBankChangeModel.countDocuments(filter),
    VendorBankChangeModel.countDocuments({ status: 'PENDING' }),
  ]);
  return { items: (items as unknown as Populated[]).map(changeView), meta: { ...buildPaginationMeta(params.page, params.limit, total), pending } };
}

const oneChange = async (id: unknown) => changeView(await VendorBankChangeModel.findById(id).populate(PEOPLE).lean() as unknown as Populated);

/** Only one of two people clicking at the same time gets it. */
async function review(id: string, set: { status: 'APPROVED' | 'REJECTED'; note?: string }, user: AccessTokenPayload) {
  const change = Types.ObjectId.isValid(id)
    ? await VendorBankChangeModel.findOneAndUpdate({ _id: id, status: 'PENDING' }, { $set: { ...set, reviewedBy: user.sub, reviewedAt: new Date() } }, { new: true }).select('+accountSealed').lean()
    : null;
  if (change) return change;
  if (!Types.ObjectId.isValid(id) || !await VendorBankChangeModel.exists({ _id: id })) throw new NotFoundError('Bank change not found');
  throw new ConflictError('This change was already reviewed or replaced by a newer one.', 'BANK_CHANGE_REVIEWED');
}

export async function approveBankChange(id: string, note: string | undefined, user: AccessTokenPayload) {
  const change = await review(id, { status: 'APPROVED', ...(note ? { note } : {}) }, user);
  try {
    const accountNumber = openSecret(change.accountSealed);
    if (!accountNumber) throw new ConflictError('This account number can no longer be read. Reject the change and ask the vendor to send it again.', 'BANK_CHANGE_UNREADABLE');
    const saved = await VendorModel.updateOne({ _id: change.vendorId }, {
      $set: {
        bankDetails: { accountNumber, ifsc: change.ifsc, accountHolderName: change.accountHolderName },
        'kyc.bank': { status: 'VERIFIED', ...(note ? { note } : {}), by: new Types.ObjectId(user.sub), at: new Date() },
      },
    });
    if (!saved.matchedCount) throw new NotFoundError('This vendor no longer exists');
  } catch (error) {
    await VendorBankChangeModel.updateOne({ _id: change._id }, { $set: { status: 'PENDING' }, $unset: { reviewedBy: 1, reviewedAt: 1, note: 1 } });
    throw error;
  }
  await log('VENDOR_BANK_CHANGE_APPROVED', change.vendorId, user, { changeId: id, account: change.accountMasked, ifsc: change.ifsc });
  return oneChange(id);
}

export async function rejectBankChange(id: string, note: string, user: AccessTokenPayload) {
  const change = await review(id, { status: 'REJECTED', note }, user);
  await log('VENDOR_BANK_CHANGE_REJECTED', change.vendorId, user, { changeId: id, account: change.accountMasked, note });
  return oneChange(id);
}

/** The full number, for the person making the payment. `id` is a change, or a vendor for the account in use. Every look is logged. */
export async function revealBankAccount(id: string, user: AccessTokenPayload) {
  const change = Types.ObjectId.isValid(id) ? await VendorBankChangeModel.findById(id).select('+accountSealed').lean() : null;
  const vendor = change ? null : await vendorOf(id);
  const account = change ? openSecret(change.accountSealed) : vendor!.bankDetails?.accountNumber;
  if (!account) throw new NotFoundError(change ? 'This account number can no longer be read' : 'No bank account is saved for this vendor');
  const bank = change ?? vendor!.bankDetails!;
  // Logged first: nobody sees the number without a trace.
  await log('VENDOR_BANK_ACCOUNT_VIEWED', change?.vendorId ?? vendor!._id, user, { ...(change ? { changeId: id } : {}), account: maskAccount(account) });
  return { accountNumber: account, ifsc: bank.ifsc, accountHolderName: bank.accountHolderName };
}
