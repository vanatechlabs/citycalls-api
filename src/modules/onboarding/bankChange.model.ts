import { Schema, Types, model } from 'mongoose';

// A vendor's request to be paid into another bank account. The account in
// use (Vendor.bankDetails) stays until finance approves the change. The full
// number is encrypted here; screens get the masked copy.
export const BANK_CHANGE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'REPLACED'] as const;
export type BankChangeStatus = (typeof BANK_CHANGE_STATUSES)[number];

export interface MaskedBankAccount { accountMasked?: string; ifsc?: string; accountHolderName?: string }

export interface VendorBankChange {
  _id: Types.ObjectId;
  vendorId: Types.ObjectId;
  status: BankChangeStatus;
  accountSealed: string;
  accountMasked: string;
  ifsc: string;
  accountHolderName: string;
  /** The account in use when this was asked for. */
  previous?: MaskedBankAccount;
  /** PARTNER: the owner in the Vendor app. OFFICE: typed on the vendor's page. */
  source: 'PARTNER' | 'OFFICE';
  requestedBy: Types.ObjectId;
  reviewedBy?: Types.ObjectId;
  reviewedAt?: Date;
  note?: string;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<VendorBankChange>(
  {
    vendorId: { type: Schema.Types.ObjectId, ref: 'Vendor', required: true },
    status: { type: String, enum: BANK_CHANGE_STATUSES, default: 'PENDING' },
    accountSealed: { type: String, required: true, select: false },
    accountMasked: { type: String, required: true },
    ifsc: { type: String, required: true },
    accountHolderName: { type: String, required: true, trim: true },
    previous: { type: new Schema({ accountMasked: String, ifsc: String, accountHolderName: String }, { _id: false }), required: false },
    source: { type: String, enum: ['PARTNER', 'OFFICE'], required: true },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: Date,
    note: { type: String, trim: true, maxlength: 300 },
  },
  { timestamps: true },
);

schema.index({ vendorId: 1, createdAt: -1 });
schema.index({ status: 1, createdAt: -1 });
// One open request per vendor.
schema.index({ vendorId: 1 }, { unique: true, partialFilterExpression: { status: 'PENDING' }, name: 'one_pending_per_vendor' });

export const VendorBankChangeModel = model<VendorBankChange>('VendorBankChange', schema);
