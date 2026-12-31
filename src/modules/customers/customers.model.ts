import { Schema, model, Document, Types } from 'mongoose';
import { linkCustomerRecord, mobileKeysOf } from '../customer-profiles/customerProfile.sync';

// docs/09-database-architecture.md §2 "customers" / "customer_products".
export const CONSENT_STATES = ['GRANTED', 'REVOKED', 'NOT_ASKED'] as const;
export type ConsentState = (typeof CONSENT_STATES)[number];

interface IContact {
  name: string;
  mobile: string;
  isPrimary: boolean;
}

interface IAddress extends Types.Subdocument {
  label?: string;
  line1?: string;
  line2?: string;
  landmark?: string;
  city: string;
  state: string;
  pinCode: string;
  country: string;
  isDefault: boolean;
  geo?: { lat: number; lng: number };
}

export interface ICustomer extends Document {
  userId?: Types.ObjectId;
  // Master-driven (masterType CUSTOMER_TYPE — e.g. RESIDENTIAL/COMMERCIAL),
  // not a fixed enum, so new types can be added from the Masters screen
  // without a schema change.
  customerType: string;
  name: string;
  businessName?: string;
  gstin?: string;
  email?: string; // needed for email notifications/marketing — Customer.userId (if linked) has its own email, but not every customer has a User account
  contacts: IContact[];
  addresses: Types.DocumentArray<IAddress>;
  tags: string[];
  segments: string[];
  notes: string[];
  consent: {
    whatsapp: ConsentState;
    email: ConsentState;
    sms: ConsentState;
  };
  blacklisted: boolean;
  duplicateOfCustomerId?: Types.ObjectId;
  // Multiple tokens — a customer may be logged in on more than one device.
  // sendEachForMulticast (pushAdapter.ts) sends to all of them; individual
  // stale/invalid tokens returned by FCM just fail silently per-token rather
  // than failing the whole notification.
  fcmTokens: string[];
  /** Mobiles in `contacts` as plain 10 digits, main one first: what customers are matched and searched by. */
  mobileKeys?: string[];
  createdAt: Date;
  updatedAt: Date;
}

const customerSchema = new Schema<ICustomer>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    customerType: { type: String, default: 'RESIDENTIAL' },
    name: { type: String, required: true, trim: true },
    businessName: { type: String, trim: true },
    gstin: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    contacts: [
      {
        name: String,
        mobile: { type: String, required: true },
        isPrimary: { type: Boolean, default: false },
      },
    ],
    addresses: [
      {
        label: String,
        line1: { type: String },
        line2: String,
        landmark: String,
        city: { type: String, required: true },
        state: { type: String, required: true },
        pinCode: { type: String, required: true },
        country: { type: String, default: 'India' },
        isDefault: { type: Boolean, default: false },
        geo: { lat: Number, lng: Number },
      },
    ],
    tags: { type: [String], default: [] },
    segments: { type: [String], default: [] },
    notes: { type: [String], default: [] },
    consent: {
      whatsapp: { type: String, enum: CONSENT_STATES, default: 'NOT_ASKED' },
      email: { type: String, enum: CONSENT_STATES, default: 'NOT_ASKED' },
      sms: { type: String, enum: CONSENT_STATES, default: 'NOT_ASKED' },
    },
    blacklisted: { type: Boolean, default: false },
    duplicateOfCustomerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    fcmTokens: { type: [String], default: [] },
    mobileKeys: { type: [String], default: undefined, select: false },
  },
  { timestamps: true }
);

customerSchema.index({ 'contacts.mobile': 1 });
customerSchema.index({ 'addresses.pinCode': 1 });
customerSchema.index({ name: 'text' });
customerSchema.index({ mobileKeys: 1 });

customerSchema.pre('save', function () {
  if (this.isNew || this.isModified('contacts')) this.mobileKeys = mobileKeysOf(this.contacts);
  this.$locals.isNewCustomer = this.isNew;
});
// updateCustomer replaces the contacts with findByIdAndUpdate.
customerSchema.pre('findOneAndUpdate', function () {
  const update = this.getUpdate() as Record<string, unknown> | null;
  const contacts = (update?.contacts ?? (update?.$set as Record<string, unknown> | undefined)?.contacts) as ICustomer['contacts'] | undefined;
  if (contacts) this.set({ mobileKeys: mobileKeysOf(contacts) });
});
// All Customers lists app and office customers too, so their profile follows
// the record. Never fails the save that triggered it.
customerSchema.post('save', async function (customer) {
  await linkCustomerRecord(customer, { isNew: !!customer.$locals.isNewCustomer });
});
customerSchema.post('findOneAndUpdate', async function (customer: ICustomer | null) {
  const update = this.getUpdate() as Record<string, unknown> | null;
  const set = { ...update, ...(update?.$set as Record<string, unknown> | undefined) };
  // A push token or consent change says nothing new about who they are.
  if (customer?._id && ['contacts', 'name', 'email', 'userId', 'addresses'].some((field) => field in set)) await linkCustomerRecord(customer);
});

export const CustomerModel = model<ICustomer>('Customer', customerSchema);

export interface ICustomerProduct extends Document {
  customerId: Types.ObjectId;
  brandId: Types.ObjectId;
  productTypeId: Types.ObjectId;
  modelNumber?: string;
  serialNumber?: string;
  purchaseDate?: Date;
  warrantyExpiresAt?: Date;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const customerProductSchema = new Schema<ICustomerProduct>(
  {
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    brandId: { type: Schema.Types.ObjectId, ref: 'Master', required: true },
    productTypeId: { type: Schema.Types.ObjectId, ref: 'Master', required: true },
    modelNumber: { type: String },
    serialNumber: { type: String },
    purchaseDate: { type: Date },
    warrantyExpiresAt: { type: Date },
    notes: { type: String },
  },
  { timestamps: true }
);

customerProductSchema.index({ customerId: 1 });
customerProductSchema.index({ serialNumber: 1 });

export const CustomerProductModel = model<ICustomerProduct>('CustomerProduct', customerProductSchema);
