import { Schema, model, Document, Types } from 'mongoose';

// docs/09-database-architecture.md §2 "vendor_invoices / vendor_payouts" —
// the vendor-facing settlement chain, structurally parallel to the customer-
// facing one but simpler (no GST line-item breakdown needed at this stage).
export const VENDOR_INVOICE_STATUSES = ['PENDING', 'APPROVED', 'PAID', 'DISPUTED'] as const;
export type VendorInvoiceStatus = (typeof VENDOR_INVOICE_STATUSES)[number];

/**
 * How one job became money for the vendor, kept as it was on the day: the
 * vendor's rate may change later and one invoice can hold jobs with
 * different rates. Missing on invoices made before December 2026.
 */
export interface VendorInvoiceLine {
  serviceRequestId: Types.ObjectId;
  invoiceId: Types.ObjectId;
  jobAmount: number;
  /** Tax included in jobAmount. */
  taxes: number;
  commissionRate: number;
  commissionAmount: number;
  cashKept: number;
  net: number;
  businessCategory?: string;
}

/**
 * JOB = made from paid jobs. ADJUSTMENT = a signed entry with no jobs of its
 * own (bonus, deduction, refund…). An adjustment is an ordinary vendor
 * invoice, so it is paid, listed and shown to the vendor like any other and
 * the job's own figures are never edited.
 */
export const VENDOR_INVOICE_KINDS = ['JOB', 'ADJUSTMENT'] as const;
export const ADJUSTMENT_TYPES = ['BONUS', 'DEDUCTION', 'CORRECTION', 'REFUND', 'REOPEN'] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export interface VendorAdjustment {
  type: AdjustmentType;
  /** Plain words; the vendor reads this. */
  reason: string;
  /** The unpaid vendor invoice it travels with. Unset = waits for the vendor's next payout. */
  attachedToInvoiceId?: Types.ObjectId;
  /** What it puts right, when that was already paid. */
  correctsInvoiceId?: Types.ObjectId;
  correctsPayoutId?: Types.ObjectId;
  serviceRequestId?: Types.ObjectId;
  /** Same event twice (a double click, a repeated refund) = one entry. */
  sourceKey?: string;
}

/** "Don't pay this yet." The status stays, so older apps keep reading it. */
export interface MoneyHold {
  at: Date;
  reason: string;
  by?: Types.ObjectId;
  source: 'OFFICE' | 'REOPEN';
}

export interface IVendorInvoice extends Document {
  kind?: (typeof VENDOR_INVOICE_KINDS)[number];
  lines?: VendorInvoiceLine[];
  businessCategories?: string[];
  adjustment?: VendorAdjustment;
  hold?: MoneyHold;
  rejection?: { at: Date; reason: string; by?: Types.ObjectId };
  approvedBy?: Types.ObjectId;
  approvedAt?: Date;
  /** The payout it is in. Set together with VendorPayout.vendorInvoiceIds. */
  payoutId?: Types.ObjectId;
  /** Free repeat visits already looked at, so a released hold isn't put back. */
  heldForJobs?: Types.ObjectId[];
  number: string;
  vendorId: Types.ObjectId;
  serviceRequestIds: Types.ObjectId[];
  periodStart?: Date;
  periodEnd?: Date;
  amount: number;
  // cashKept: cash the vendor's own people took from customers. It is already
  // in their hands, so it comes off what we pay; a negative netPayable means
  // the vendor owes us the commission.
  commissionBreakup: { grossAmount: number; commissionRate: number; commissionAmount: number; cashKept?: number; netPayable: number };
  autoCreated?: boolean;
  status: VendorInvoiceStatus;
  createdAt: Date;
  updatedAt: Date;
}

const holdSchema = new Schema<MoneyHold>(
  {
    at: { type: Date, required: true },
    reason: { type: String, required: true, maxlength: 500 },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    source: { type: String, enum: ['OFFICE', 'REOPEN'], default: 'OFFICE' },
  },
  { _id: false }
);

const vendorInvoiceSchema = new Schema<IVendorInvoice>(
  {
    kind: { type: String, enum: VENDOR_INVOICE_KINDS, default: 'JOB' },
    lines: {
      type: [new Schema<VendorInvoiceLine>({
        serviceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest', required: true },
        invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', required: true },
        jobAmount: { type: Number, required: true },
        taxes: { type: Number, default: 0 },
        commissionRate: { type: Number, required: true },
        commissionAmount: { type: Number, required: true },
        cashKept: { type: Number, default: 0 },
        net: { type: Number, required: true },
        businessCategory: String,
      }, { _id: false })],
      default: undefined,
    },
    businessCategories: { type: [String], default: undefined },
    adjustment: {
      type: new Schema<VendorAdjustment>({
        type: { type: String, enum: ADJUSTMENT_TYPES, required: true },
        reason: { type: String, required: true, maxlength: 500 },
        attachedToInvoiceId: { type: Schema.Types.ObjectId, ref: 'VendorInvoice' },
        correctsInvoiceId: { type: Schema.Types.ObjectId, ref: 'VendorInvoice' },
        correctsPayoutId: { type: Schema.Types.ObjectId, ref: 'VendorPayout' },
        serviceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest' },
        sourceKey: String,
      }, { _id: false }),
      required: false,
    },
    hold: { type: holdSchema, required: false },
    rejection: {
      type: new Schema({ at: { type: Date, required: true }, reason: { type: String, required: true, maxlength: 500 }, by: { type: Schema.Types.ObjectId, ref: 'User' } }, { _id: false }),
      required: false,
    },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: Date,
    payoutId: { type: Schema.Types.ObjectId, ref: 'VendorPayout' },
    heldForJobs: { type: [Schema.Types.ObjectId], default: undefined },
    number: { type: String, required: true, unique: true },
    vendorId: { type: Schema.Types.ObjectId, ref: 'Vendor', required: true },
    serviceRequestIds: [{ type: Schema.Types.ObjectId, ref: 'ServiceRequest' }],
    periodStart: { type: Date },
    periodEnd: { type: Date },
    amount: { type: Number, required: true },
    commissionBreakup: {
      grossAmount: { type: Number, required: true },
      commissionRate: { type: Number, required: true },
      commissionAmount: { type: Number, required: true },
      cashKept: { type: Number, default: 0 },
      netPayable: { type: Number, required: true },
    },
    autoCreated: { type: Boolean },
    status: { type: String, enum: VENDOR_INVOICE_STATUSES, default: 'PENDING' },
  },
  { timestamps: true }
);

vendorInvoiceSchema.index({ vendorId: 1, status: 1 });
vendorInvoiceSchema.index({ createdAt: -1 });
vendorInvoiceSchema.index({ 'adjustment.attachedToInvoiceId': 1 }, { sparse: true });
vendorInvoiceSchema.index({ 'adjustment.sourceKey': 1 }, { unique: true, partialFilterExpression: { 'adjustment.sourceKey': { $type: 'string' } } });
vendorInvoiceSchema.index({ serviceRequestIds: 1 }, { unique: true, partialFilterExpression: { 'serviceRequestIds.0': { $exists: true } } });

export const VendorInvoiceModel = model<IVendorInvoice>('VendorInvoice', vendorInvoiceSchema);

export const VENDOR_PAYOUT_STATUSES = ['PENDING', 'PROCESSING', 'PAID', 'FAILED'] as const;
export type VendorPayoutStatus = (typeof VENDOR_PAYOUT_STATUSES)[number];

export interface IVendorPayout extends Document {
  number: string;
  vendorId: Types.ObjectId;
  vendorInvoiceIds: Types.ObjectId[];
  amount: number;
  status: VendorPayoutStatus;
  /** The settlement date the office typed: when the money left the bank. */
  paidAt?: Date;
  reference?: string;
  paidBy?: Types.ObjectId;
  /** A Super Admin paid something they had approved themselves. */
  sameApprover?: boolean;
  /** Bank slip, a File record (entityType VENDOR_PAYOUT). */
  evidenceFileId?: Types.ObjectId;
  note?: string;
  businessCategories?: string[];
  hold?: MoneyHold;
  failure?: { at: Date; reason: string; by?: Types.ObjectId };
  createdAt: Date;
  updatedAt: Date;
}

const vendorPayoutSchema = new Schema<IVendorPayout>(
  {
    number: { type: String, required: true, unique: true },
    vendorId: { type: Schema.Types.ObjectId, ref: 'Vendor', required: true },
    vendorInvoiceIds: [{ type: Schema.Types.ObjectId, ref: 'VendorInvoice' }],
    amount: { type: Number, required: true },
    status: { type: String, enum: VENDOR_PAYOUT_STATUSES, default: 'PENDING' },
    paidAt: { type: Date },
    reference: { type: String },
    paidBy: { type: Schema.Types.ObjectId, ref: 'User' },
    sameApprover: Boolean,
    evidenceFileId: { type: Schema.Types.ObjectId, ref: 'File' },
    note: { type: String, maxlength: 1000 },
    businessCategories: { type: [String], default: undefined },
    hold: { type: holdSchema, required: false },
    failure: {
      type: new Schema({ at: { type: Date, required: true }, reason: { type: String, required: true, maxlength: 500 }, by: { type: Schema.Types.ObjectId, ref: 'User' } }, { _id: false }),
      required: false,
    },
  },
  { timestamps: true }
);

vendorPayoutSchema.index({ vendorId: 1, status: 1 });
vendorPayoutSchema.index({ createdAt: -1 });
vendorPayoutSchema.index({ vendorInvoiceIds: 1 }, { unique: true });

export const VendorPayoutModel = model<IVendorPayout>('VendorPayout', vendorPayoutSchema);
