import { EnquiryCounterModel } from '../enquiries/enquiry.model';
import { Types } from 'mongoose';
import { CityCallsCustomerModel, CustomerActivitySource, CustomerOrigin, ICityCallsCustomer } from './customerProfile.model';

// Keeps a CityCalls customer profile for every mobile number that books a
// Service Call, is noted as a Call Enquiry or sends a website enquiry.

// "+91 98765-43210" / "098765 43210" / "919876543210" → "9876543210".
// Anything that isn't an Indian 10-digit mobile gives ''.
export function normalizePhone(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const digits = String(value).replace(/\D/g, '');
  const local = digits.length > 10 && /^(91|0)/.test(digits) ? digits.slice(-10) : digits;
  return /^[6-9]\d{9}$/.test(local) ? local : '';
}

export interface CustomerContact {
  phone: string;
  name?: string;
  email?: string;
  altPhone?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  // When the call / enquiry happened — the newest one's details win.
  at: Date;
  source: CustomerActivitySource;
  // Website, mobile app or CRM: added to the profile's `sources`.
  origin?: CustomerOrigin;
  // Their record in `customers`, when that is what this comes from.
  customerId?: Types.ObjectId;
  // A new call / enquiry (not an edit or the backfill): also brings back a
  // profile that was removed from All Customers.
  isNew?: boolean;
}

const COUNTER_ID = 'CITYCALLS_CUSTOMER';

export function formatCustomerCode(seq: number) {
  return `CC-${String(seq).padStart(6, '0')}`;
}

async function nextCustomerCode() {
  return (await takeCustomerCodes(1))[0];
}

// Several codes at once, for filling in many profiles together.
export async function takeCustomerCodes(count: number): Promise<string[]> {
  const counter = await EnquiryCounterModel.findOneAndUpdate({ _id: COUNTER_ID }, { $inc: { seq: count } }, { new: true, upsert: true });
  return Array.from({ length: count }, (_, i) => formatCustomerCode(counter.seq - count + 1 + i));
}

const isDuplicateKeyError = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000;

// Only the fields this record actually has (an enquiry with no email
// mustn't wipe the email a service call saved).
function detailsOf(contact: CustomerContact) {
  const details: Record<string, string> = {};
  const put = (key: string, value?: string, max = 300) => {
    const clean = value?.trim();
    if (clean) details[key] = clean.slice(0, max);
  };
  put('name', contact.name, 120);
  put('email', contact.email?.toLowerCase(), 160);
  put('altPhone', normalizePhone(contact.altPhone) || undefined, 15);
  put('address', contact.address);
  put('city', contact.city, 80);
  put('state', contact.state, 80);
  put('pincode', contact.pincode, 6);
  return details;
}

// Creates or updates the profile for this contact's mobile number. Never
// throws for bad data (an unusable number is skipped) so it can't break the
// booking / enquiry that triggered it. Returns the profile, or null.
export async function recordCustomerContact(contact: CustomerContact): Promise<ICityCallsCustomer | null> {
  const phone = normalizePhone(contact.phone);
  if (!phone) return null;
  const at = contact.at instanceof Date && !Number.isNaN(contact.at.getTime()) ? contact.at : new Date();
  const details = detailsOf(contact);
  const links = {
    ...(contact.origin ? { sources: contact.origin } : {}),
    ...(contact.customerId ? { customerIds: contact.customerId } : {}),
  };
  const addLinks = Object.keys(links).length ? { $addToSet: links } : {};

  for (let attempt = 0; attempt < 3; attempt++) {
    // Newer than (or as new as) what we have → its details become current.
    const newer = await CityCallsCustomerModel.findOneAndUpdate(
      { phone, lastSeenAt: { $lte: at } },
      {
        $set: { ...details, lastSeenAt: at, lastSource: contact.source },
        $min: { firstSeenAt: at },
        ...addLinks,
        ...(contact.isNew ? { $unset: { deletedAt: 1, deletedBy: 1 } } : {}),
      },
      { new: true }
    );
    if (newer) return newer;

    // Older activity → only fills in what the profile doesn't have yet.
    const existing = await CityCallsCustomerModel.findOne({ phone });
    if (existing) {
      const missing = Object.fromEntries(
        Object.entries(details).filter(([key]) => !existing.get(key))
      );
      return CityCallsCustomerModel.findOneAndUpdate(
        { phone },
        { $set: missing, $min: { firstSeenAt: at }, ...addLinks },
        { new: true }
      );
    }

    try {
      return await CityCallsCustomerModel.create({
        ...details,
        name: details.name || 'Customer',
        phone,
        customerCode: await nextCustomerCode(),
        firstSeenAt: at,
        lastSeenAt: at,
        lastSource: contact.source,
        sources: contact.origin ? [contact.origin] : [],
        customerIds: contact.customerId ? [contact.customerId] : [],
      });
    } catch (error) {
      // Another request created this number at the same moment — go again.
      if (!isDuplicateKeyError(error)) throw error;
    }
  }
  return CityCallsCustomerModel.findOne({ phone });
}

// Fire-and-forget wrapper for the create / update paths of other modules:
// a profile problem is logged, never surfaced to the person saving.
export async function syncCustomerSafely(contact: CustomerContact) {
  try {
    await recordCustomerContact(contact);
  } catch (error) {
    console.error('[customer-profiles] could not update the customer profile', error);
  }
}

type RegistrationLike = {
  phone: string; fullName?: string; email?: string; altPhone?: string; address?: string;
  city?: string; state?: string; pincode?: string; createdAt?: Date; source?: 'ADMIN' | 'WEBSITE';
};
export function contactFromRegistration(r: RegistrationLike): CustomerContact {
  return {
    phone: r.phone, name: r.fullName, email: r.email, altPhone: r.altPhone, address: r.address,
    city: r.city, state: r.state, pincode: r.pincode, at: r.createdAt ?? new Date(), source: 'SERVICE_CALL',
    ...(r.source ? { origin: r.source === 'WEBSITE' ? 'WEBSITE' as const : 'CRM' as const } : {}),
  };
}

export function contactFromCallEnquiry(e: { phone: string; name?: string; createdAt?: Date }): CustomerContact {
  return { phone: e.phone, name: e.name, at: e.createdAt ?? new Date(), source: 'CALL_ENQUIRY', origin: 'CRM' };
}

export function contactFromWebsiteEnquiry(e: { phone: string; name?: string; email?: string; location?: string; createdAt?: Date }): CustomerContact {
  // Quick Book's location ("Raj Nagar, Ghaziabad"): the whole line is the
  // address, its last part the city.
  const location = e.location?.trim();
  const city = location?.split(',').map((part) => part.trim()).filter(Boolean).pop();
  return {
    phone: e.phone, name: e.name, email: e.email, address: location || undefined, city,
    at: e.createdAt ?? new Date(), source: 'WEBSITE_ENQUIRY', origin: 'WEBSITE',
  };
}

interface CustomerRecord {
  _id: Types.ObjectId; userId?: unknown; name?: string; email?: string; createdAt?: Date;
  contacts?: { mobile?: string; isPrimary?: boolean }[];
  addresses?: { line1?: string; line2?: string; city?: string; state?: string; pinCode?: string; isDefault?: boolean }[];
}

/** Every usable mobile on a customer record, the main one first. */
export function mobileKeysOf(contacts: CustomerRecord['contacts']): string[] {
  const ordered = [...(contacts ?? [])].sort((a, b) => Number(!!b.isPrimary) - Number(!!a.isPrimary));
  return [...new Set(ordered.map((c) => normalizePhone(c.mobile)).filter(Boolean))];
}

/** A `customers` record (app login or office entry) as a contact for its profile; null without a usable mobile. */
export function contactFromCustomer(customer: CustomerRecord): CustomerContact | null {
  const [phone] = mobileKeysOf(customer.contacts);
  if (!phone) return null;
  const address = customer.addresses?.find((a) => a.isDefault) ?? customer.addresses?.[0];
  const viaApp = !!customer.userId;
  return {
    phone, name: customer.name, email: customer.email, at: customer.createdAt ?? new Date(),
    address: [address?.line1, address?.line2].filter(Boolean).join(', ') || undefined,
    city: address?.city, state: address?.state, pincode: address?.pinCode,
    source: viaApp ? 'MOBILE_APP' : 'CRM', origin: viaApp ? 'MOBILE_APP' : 'CRM', customerId: customer._id,
  };
}

/**
 * Keeps the profile of an app or office customer in step with their record.
 * The mobile is the only thing matched on: a changed number moves the link.
 */
export async function linkCustomerRecord(customer: CustomerRecord, { isNew = false } = {}): Promise<void> {
  try {
    const keys = mobileKeysOf(customer.contacts);
    await CityCallsCustomerModel.updateMany({ customerIds: customer._id, phone: { $nin: keys } }, { $pull: { customerIds: customer._id } });
    const contact = contactFromCustomer(customer);
    if (!contact) return;
    await recordCustomerContact({ ...contact, isNew });
    if (keys.length > 1) await CityCallsCustomerModel.updateMany({ phone: { $in: keys.slice(1) } }, { $addToSet: { customerIds: customer._id } });
  } catch (error) {
    console.error('[customer-profiles] could not link the customer record', error);
  }
}
