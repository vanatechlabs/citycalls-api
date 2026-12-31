import { Document, Schema, Types, model } from 'mongoose';
import { ActorSnapshot, actorSnapshotSchema } from '../../lib/actor';

// Customer Section → All Customers: one profile per mobile number, across
// Service Calls (registrations), Call Enquiries and website enquiries. It
// only holds who the customer is (CityCalls ID + latest contact details);
// their history and counts are read live from those records, so the
// profile is never out of step with them.
// MOBILE_APP / CRM: known only from the app or the office's own customer list.
export const CUSTOMER_ACTIVITY_SOURCES = ['SERVICE_CALL', 'CALL_ENQUIRY', 'WEBSITE_ENQUIRY', 'MOBILE_APP', 'CRM'] as const;
export type CustomerActivitySource = (typeof CUSTOMER_ACTIVITY_SOURCES)[number];

// Where we know the customer from; one person can come from all three.
export const CUSTOMER_ORIGINS = ['WEBSITE', 'MOBILE_APP', 'CRM'] as const;
export type CustomerOrigin = (typeof CUSTOMER_ORIGINS)[number];

export interface ICityCallsCustomer extends Document {
  // "CC-000123" — the customer's CityCalls ID.
  customerCode: string;
  // 10 digits, no +91 / spaces.
  phone: string;
  name: string;
  email?: string;
  altPhone?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  firstSeenAt: Date;
  // Date of their latest call / enquiry; contact details follow that record.
  lastSeenAt: Date;
  lastSource: CustomerActivitySource;
  sources: CustomerOrigin[];
  // Their records in `customers` (app login / office), matched by mobile and
  // by nothing else. Jobs hang on these. Usually one; more when the same
  // number was entered twice.
  customerIds: Types.ObjectId[];
  // Id kept aside for the `customers` record made from a call, so two people
  // converting calls of a new customer at once make one record, not two.
  newCustomerId?: Types.ObjectId;
  // Removed from All Customers (their calls / enquiries stay). A new call or
  // enquiry from the same mobile brings the profile back.
  deletedAt?: Date;
  deletedBy?: ActorSnapshot;
  // A New Enquiry (no service call) closed from All Customers. Their next
  // call / enquiry (lastSeenAt after this) makes them New again.
  enquiryClosed?: { at: Date; by: ActorSnapshot; note: string };
  createdAt: Date;
  updatedAt: Date;
}

const customerSchema = new Schema<ICityCallsCustomer>(
  {
    customerCode: { type: String, required: true, unique: true, trim: true, uppercase: true },
    phone: { type: String, required: true, unique: true, trim: true, maxlength: 10 },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, trim: true, lowercase: true, maxlength: 160 },
    altPhone: { type: String, trim: true, maxlength: 15 },
    address: { type: String, trim: true, maxlength: 300 },
    city: { type: String, trim: true, maxlength: 80 },
    state: { type: String, trim: true, maxlength: 80 },
    pincode: { type: String, trim: true, maxlength: 6 },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    lastSource: { type: String, enum: CUSTOMER_ACTIVITY_SOURCES, required: true },
    sources: { type: [{ type: String, enum: CUSTOMER_ORIGINS }], default: [] },
    customerIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Customer' }], default: [] },
    newCustomerId: { type: Schema.Types.ObjectId, ref: 'Customer', select: false },
    deletedAt: { type: Date },
    deletedBy: { type: actorSnapshotSchema },
    enquiryClosed: {
      type: new Schema(
        { at: { type: Date, required: true }, by: { type: actorSnapshotSchema, required: true }, note: { type: String, trim: true, maxlength: 1000 } },
        { _id: false }
      ),
    },
  },
  { timestamps: true }
);

customerSchema.index({ lastSeenAt: -1 });
customerSchema.index({ email: 1 });
customerSchema.index({ name: 1 });
customerSchema.index({ customerIds: 1 });
customerSchema.index({ sources: 1, lastSeenAt: -1 });

export const CityCallsCustomerModel = model<ICityCallsCustomer>('CityCallsCustomer', customerSchema, 'cityCallsCustomers');

// One document: set once every existing call / enquiry has been turned into
// profiles, so the backfill runs only once.
//
// The same collection holds the workspace's own switch ('workspace-settings').
interface CustomerProfilesMeta {
  _id: string;
  version: number;
  at: Date;
  // Turn website and phone calls into jobs on their own. Off unless switched on.
  autoConvert?: boolean;
  by?: ActorSnapshot;
}
const metaSchema = new Schema<CustomerProfilesMeta>({
  _id: { type: String, required: true },
  version: { type: Number, required: true },
  at: { type: Date, required: true },
  autoConvert: { type: Boolean },
  by: { type: actorSnapshotSchema },
});
export const CustomerProfilesMetaModel = model('CityCallsCustomerMeta', metaSchema, 'cityCallsCustomerMeta');
