import { CallEnquiryModel } from '../call-enquiries/callEnquiry';
import { CustomerModel } from '../customers/customers.model';
import { EnquiryModel } from '../enquiries/enquiry.model';
import { RegistrationModel } from '../registrations/registration.model';
import { HelpNowQuickBookingModel } from '../websites/help-now/quick-bookings/helpNowQuickBooking.model';
import { CustomerProfilesMetaModel } from './customerProfile.model';
import {
  contactFromCallEnquiry, contactFromCustomer, contactFromRegistration, contactFromWebsiteEnquiry, CustomerContact, recordCustomerContact,
} from './customerProfile.sync';

// ── One-time backfill ───────────────────────────────────────────────────────
const BACKFILL_ID = 'backfill';
// 2: also ClapPro "Book Now" requests and app / office customer records, so
// All Customer List has everyone who enquired or booked anywhere.
const BACKFILL_VERSION = 2;

// Turns every existing call / enquiry / customer record into profiles, oldest
// first, so the latest details win. Runs once per version (in the background
// after the server starts); new records keep profiles up to date from then
// on. Removed profiles stay removed.
export async function backfillCustomerProfiles() {
  const done = await CustomerProfilesMetaModel.findById(BACKFILL_ID).lean();
  if (done && done.version >= BACKFILL_VERSION) return;

  const started = Date.now();
  const [registrations, callEnquiries, enquiries, helpNowBookings, customers] = await Promise.all([
    RegistrationModel.find().select('phone fullName email altPhone address city state pincode createdAt').lean(),
    CallEnquiryModel.find().select('phone name createdAt').lean(),
    EnquiryModel.find().select('phone name email location createdAt').lean(),
    HelpNowQuickBookingModel.find().select('phone name createdAt').lean(),
    CustomerModel.find().select('userId name email contacts addresses createdAt').lean<Parameters<typeof contactFromCustomer>[0][]>(),
  ]);
  const contacts = [
    ...registrations.map(contactFromRegistration),
    ...callEnquiries.map(contactFromCallEnquiry),
    ...enquiries.map(contactFromWebsiteEnquiry),
    ...helpNowBookings.map(contactFromWebsiteEnquiry),
    ...customers.map(contactFromCustomer).filter((c): c is CustomerContact => !!c),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());

  for (const contact of contacts) await recordCustomerContact(contact);

  await CustomerProfilesMetaModel.updateOne(
    { _id: BACKFILL_ID },
    { $set: { version: BACKFILL_VERSION, at: new Date() } },
    { upsert: true }
  );
  console.log(`[customer-profiles] built profiles from ${contacts.length} calls / enquiries / customers in ${Date.now() - started} ms`);
}
