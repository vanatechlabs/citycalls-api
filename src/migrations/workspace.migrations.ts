import type { AnyBulkWriteOperation } from 'mongoose';
import { CallEnquiryModel } from '../modules/call-enquiries/callEnquiry';
import { CityCallsCustomerModel, CustomerOrigin, ICityCallsCustomer } from '../modules/customer-profiles/customerProfile.model';
import { contactFromCustomer, mobileKeysOf, normalizePhone, takeCustomerCodes } from '../modules/customer-profiles/customerProfile.sync';
import { CustomerModel, ICustomer } from '../modules/customers/customers.model';
import { EnquiryModel } from '../modules/enquiries/enquiry.model';
import { NotificationModel } from '../modules/notifications/notificationTemplates.model';
import { RegistrationModel } from '../modules/registrations/registration.model';
import { ServiceRequestModel } from '../modules/service-requests/serviceRequests.model';
import { HelpNowQuickBookingModel } from '../modules/websites/help-now/quick-bookings/helpNowQuickBooking.model';
import type { Migration } from './runner';

const BATCH = 500;
const sameList = (a: string[] | undefined, b: string[]) => !!a && a.length === b.length && a.every((value, i) => value === b[i]);

/** Plain 10-digit mobiles next to the ones people typed ("+91 98…"), so matching and search can use an index. */
async function fillMobileKeys() {
  let changed = 0;
  let operations: AnyBulkWriteOperation<ICustomer>[] = [];
  const flush = async () => {
    if (operations.length) changed += (await CustomerModel.bulkWrite(operations, { ordered: false, timestamps: false })).modifiedCount;
    operations = [];
  };
  for await (const customer of CustomerModel.find().select('contacts +mobileKeys').lean().cursor({ batchSize: BATCH })) {
    const mobileKeys = mobileKeysOf(customer.contacts);
    if (sameList(customer.mobileKeys, mobileKeys)) continue;
    operations.push({ updateOne: { filter: { _id: customer._id }, update: { $set: { mobileKeys } } } });
    if (operations.length >= BATCH) await flush();
  }
  await flush();
  return { customersUpdated: changed };
}

/**
 * A profile for every app and office customer, so All Customers shows them
 * too. Joined to an existing profile by the same mobile and nothing else; a
 * profile's own details are never overwritten, only missing ones filled in,
 * and one removed from the list stays removed.
 */
async function profilesForCustomers() {
  let linked = 0;
  let created = 0;
  let skipped = 0;
  const latestJob = new Map((await ServiceRequestModel.aggregate<{ _id: unknown; at: Date }>([{ $group: { _id: '$customerId', at: { $max: '$createdAt' } } }])).map((row) => [String(row._id), row.at]));

  type Row = Parameters<typeof contactFromCustomer>[0] & { _id: ICustomer['_id'] };
  const handle = async (customers: Row[]) => {
    const contacts = customers.flatMap((customer) => {
      const contact = contactFromCustomer(customer);
      if (!contact) skipped++;
      return contact ? [{ customer, contact }] : [];
    });
    const existing = new Set((await CityCallsCustomerModel.find({ phone: { $in: contacts.map((c) => c.contact.phone) } }).select('phone').lean()).map((p) => p.phone));
    const fresh = [...new Set(contacts.map((c) => c.contact.phone).filter((phone) => !existing.has(phone)))];
    if (fresh.length) {
      const codes = await takeCustomerCodes(fresh.length);
      const rows = fresh.map((phone, i) => {
        const { customer, contact } = contacts.find((c) => c.contact.phone === phone)!;
        const lastSeenAt = latestJob.get(String(customer._id));
        return {
          customerCode: codes[i], phone, name: contact.name?.trim().slice(0, 120) || 'Customer', email: contact.email, address: contact.address?.slice(0, 300),
          city: contact.city?.slice(0, 80), state: contact.state?.slice(0, 80), pincode: contact.pincode?.slice(0, 6),
          firstSeenAt: contact.at, lastSeenAt: lastSeenAt && lastSeenAt > contact.at ? lastSeenAt : contact.at, lastSource: contact.source,
        };
      });
      try {
        created += (await CityCallsCustomerModel.insertMany(rows, { ordered: false })).length;
      } catch (error) {
        // A number that got its profile from a new call a moment ago: that profile is used.
        if ((error as { code?: number }).code !== 11000) throw error;
        created += (error as { insertedDocs?: unknown[] }).insertedDocs?.length ?? 0;
      }
    }
    const operations: AnyBulkWriteOperation<ICityCallsCustomer>[] = [];
    for (const { customer, contact } of contacts) {
      const add = { $addToSet: { sources: contact.origin, customerIds: customer._id } };
      operations.push({ updateOne: { filter: { phone: contact.phone }, update: add } });
      const seen = latestJob.get(String(customer._id));
      if (seen) operations.push({ updateOne: { filter: { phone: contact.phone, lastSeenAt: { $lt: seen } }, update: { $set: { lastSeenAt: seen } } } });
      for (const phone of mobileKeysOf(customer.contacts).slice(1)) operations.push({ updateOne: { filter: { phone }, update: { $addToSet: { customerIds: customer._id } } } });
    }
    if (operations.length) await CityCallsCustomerModel.bulkWrite(operations as never, { ordered: false, timestamps: false });
    linked += contacts.length;
  };

  let batch: Row[] = [];
  for await (const customer of CustomerModel.find().sort({ createdAt: 1 }).select('userId name email contacts addresses createdAt').lean<Row[]>().cursor({ batchSize: BATCH })) {
    batch.push(customer as unknown as Row);
    if (batch.length < BATCH) continue;
    await handle(batch);
    batch = [];
  }
  if (batch.length) await handle(batch);

  // Where the profiles made from calls and enquiries came from.
  const from: [CustomerOrigin, unknown[]][] = [
    ['WEBSITE', [
      ...await RegistrationModel.distinct('phone', { source: 'WEBSITE' }), ...await EnquiryModel.distinct('phone'), ...await HelpNowQuickBookingModel.distinct('phone'),
    ]],
    ['CRM', [...await RegistrationModel.distinct('phone', { source: 'ADMIN' }), ...await CallEnquiryModel.distinct('phone')]],
  ];
  for (const [origin, values] of from) {
    const phones = [...new Set(values.map(normalizePhone).filter(Boolean))];
    for (let i = 0; i < phones.length; i += BATCH) {
      await CityCallsCustomerModel.updateMany({ phone: { $in: phones.slice(i, i + BATCH) } }, { $addToSet: { sources: origin } }, { timestamps: false });
    }
  }
  return { linked, created, withoutMobile: skipped };
}

// Added here because the job and message models belong to other modules; a
// build that is already there is a no-op.
async function buildListIndexes() {
  await Promise.all([
    ServiceRequestModel.collection.createIndex({ createdAt: -1, _id: -1 }),
    ServiceRequestModel.collection.createIndex({ branchId: 1, createdAt: -1, _id: -1 }),
    ServiceRequestModel.collection.createIndex({ scheduledDate: 1 }),
    NotificationModel.collection.createIndex({ serviceRequestId: 1, createdAt: -1 }, { sparse: true }),
  ]);
  await Promise.all([RegistrationModel.createIndexes(), CustomerModel.createIndexes(), CityCallsCustomerModel.createIndexes()]);
}

export const workspaceMigrations: Migration[] = [
  { id: '2026-12-31-customer-mobile-keys', description: 'Store each customer\'s mobiles as plain 10 digits for matching and search', up: fillMobileKeys },
  { id: '2026-12-31-profiles-for-app-customers', description: 'Give app and office customers a profile in All Customers and note where each customer came from', up: profilesForCustomers },
  { id: '2026-12-31-workspace-indexes', description: 'Indexes for the combined request list and the customer timeline', up: buildListIndexes },
];
