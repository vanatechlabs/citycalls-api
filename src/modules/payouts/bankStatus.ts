import { Types } from 'mongoose';
import { VendorBankChangeModel } from '../onboarding/bankChange.model';
import { maskAccount } from '../onboarding/partnerIdentity';
import { VendorModel } from '../vendors/vendors.model';

export type BankState = 'VERIFIED' | 'NOT_VERIFIED' | 'REJECTED' | 'MISSING';

export interface BankStatus {
  state: BankState;
  /** The vendor asked for a different account; the saved one stays in use until that is approved. */
  changePending: boolean;
  account?: string;
  ifsc?: string;
  holder?: string;
}

export async function bankStatusOf(vendorIds: Types.ObjectId[]): Promise<Map<string, BankStatus>> {
  const [vendors, changing] = await Promise.all([
    VendorModel.find({ _id: { $in: vendorIds } }).select('bankDetails kyc.bank').lean(),
    VendorBankChangeModel.distinct('vendorId', { vendorId: { $in: vendorIds }, status: 'PENDING' }),
  ]);
  const pending = new Set(changing.map(String));
  return new Map(vendors.map((vendor) => {
    const { accountNumber, ifsc, accountHolderName } = vendor.bankDetails ?? {};
    const check = vendor.kyc?.bank?.status;
    const state: BankState = !accountNumber || !ifsc ? 'MISSING' : check === 'VERIFIED' ? 'VERIFIED' : check === 'REJECTED' ? 'REJECTED' : 'NOT_VERIFIED';
    return [String(vendor._id), { state, changePending: pending.has(String(vendor._id)), account: maskAccount(accountNumber) || undefined, ifsc, holder: accountHolderName }];
  }));
}
