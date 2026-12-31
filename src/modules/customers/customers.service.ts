import { Types } from 'mongoose';
import { CityCallsCustomerModel } from '../customer-profiles/customerProfile.model';
import { mobileKeysOf, normalizePhone, recordCustomerContact } from '../customer-profiles/customerProfile.sync';
import { CustomerModel, CustomerProductModel, ConsentState, ICustomer } from './customers.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { UserModel } from '../users/users.model';
import { ConflictError, NotFoundError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { AccessTokenPayload } from '../../lib/jwt';
import { resolveVerticalServiceIds } from '../../lib/verticals';

interface ListParams {
  page: number;
  limit: number;
  customerType?: 'INDIVIDUAL' | 'BUSINESS';
  blacklisted?: boolean;
  tag?: string;
  q?: string;
  vertical?: string;
}

// `ownerUserId`: an app customer, who only ever gets their own record.
export async function listCustomers(params: ListParams, ownerUserId?: string) {
  const filter: Record<string, unknown> = ownerUserId ? { userId: ownerUserId } : {};
  if (params.customerType) filter.customerType = params.customerType;
  if (params.blacklisted !== undefined) filter.blacklisted = params.blacklisted;
  if (params.tag) filter.tags = params.tag;
  // A customer has no direct category link — "Beauty customer" means they
  // have at least one Service Request for a service in that vertical.
  if (params.vertical) {
    const serviceIds = await resolveVerticalServiceIds(params.vertical);
    const customerIds = await ServiceRequestModel.find({ serviceId: { $in: serviceIds } }).distinct('customerId');
    filter._id = { $in: customerIds };
  }
  if (params.q) {
    // What was typed is text, not a pattern ("+91…" used to fail here).
    const rx = { $regex: escapeRegex(params.q.trim()), $options: 'i' };
    const mobile = normalizePhone(params.q);
    filter.$or = [{ name: rx }, { 'contacts.mobile': rx }, ...(mobile ? [{ mobileKeys: mobile }] : [])];
  }

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    CustomerModel.find(filter).skip(skip).limit(params.limit).sort({ createdAt: -1 }),
    CustomerModel.countDocuments(filter),
  ]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

export async function getCustomer(id: string) {
  const customer = await CustomerModel.findById(id);
  if (!customer) throw new NotFoundError('Customer not found');
  return customer;
}
export async function findOrCreateOwnCustomer(userId: string) {
  let customer: ICustomer | null = await CustomerModel.findOne({ userId });
  if (customer) return customer;

  const user = await UserModel.findById(userId);
  if (!user) throw new NotFoundError('User not found');

  customer = (await findCustomersByMobile(user.mobile))[0] ?? null;
  if (customer) {
    if (!customer.userId) {
      customer.userId = user._id;
      await customer.save();
    }
    return customer;
  }

  return CustomerModel.create({
    userId: user._id,
    name: user.name,
    contacts: [{ name: user.name, mobile: user.mobile, isPrimary: true }],
  });
}

/**
 * Customers with this mobile, however it was typed. An app login comes first,
 * then those whose main number it is, then the oldest record.
 */
export async function findCustomersByMobile(rawMobile: string): Promise<ICustomer[]> {
  const mobile = normalizePhone(rawMobile);
  // `contacts.mobile` as well: older records get their mobileKeys from a migration.
  const found = await CustomerModel.find({ $or: [{ 'contacts.mobile': rawMobile }, ...(mobile ? [{ mobileKeys: mobile }, { 'contacts.mobile': mobile }] : [])] }).sort({ createdAt: 1 }).limit(20);
  const rank = (c: ICustomer) => (c.userId ? 0 : 2) + (mobileKeysOf(c.contacts)[0] === mobile ? 0 : 1);
  return found.sort((a, b) => rank(a) - rank(b));
}

export interface NewCustomerDetails {
  name: string;
  email?: string;
  address?: { line1: string; line2?: string; landmark?: string; city: string; state: string; pinCode: string };
}

/**
 * The customer with this mobile, or a new one made from [details]. Two people
 * doing this at once for the same number get the same record: the id is put
 * aside on the number's profile first, and only one record can have it.
 */
export async function findOrCreateCustomerByMobile(rawMobile: string, details: NewCustomerDetails): Promise<{ customer: ICustomer; created: boolean }> {
  const mobile = normalizePhone(rawMobile);
  if (!mobile) throw new ConflictError('The mobile number is not a valid 10-digit number. Correct it first.', 'INVALID_MOBILE');
  const [known] = await findCustomersByMobile(mobile);
  if (known) return { customer: known, created: false };

  const address = details.address;
  await recordCustomerContact({
    phone: mobile, name: details.name, email: details.email, address: address?.line1, city: address?.city, state: address?.state, pincode: address?.pinCode,
    at: new Date(), source: 'CRM', origin: 'CRM',
  });
  await CityCallsCustomerModel.updateOne({ phone: mobile, newCustomerId: { $exists: false } }, { $set: { newCustomerId: new Types.ObjectId() } });
  const profile = await CityCallsCustomerModel.findOne({ phone: mobile }).select('+newCustomerId').orFail();
  const _id = profile.newCustomerId;
  try {
    const customer = await CustomerModel.create({
      _id,
      name: details.name.trim() || 'Customer',
      email: details.email,
      contacts: [{ name: details.name, mobile, isPrimary: true }],
      ...(address ? { addresses: [{ ...address, isDefault: true }] } : {}),
    });
    return { customer, created: true };
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    return { customer: await CustomerModel.findById(_id).orFail(), created: false };
  }
}

// Duplicate detection per docs/04-modules-and-feature-list.md M5 — matches on mobile
// (authoritative), or name/GSTIN/business-name similarity (suggestion only, never auto-merge).
export async function findDuplicates(data: {
  mobile?: string;
  gstin?: string;
  businessName?: string;
  name?: string;
}) {
  const or: Record<string, unknown>[] = [];
  if (data.mobile) {
    or.push({ 'contacts.mobile': data.mobile });
    const mobile = normalizePhone(data.mobile);
    if (mobile) or.push({ mobileKeys: mobile });
  }
  if (data.gstin) or.push({ gstin: data.gstin });
  if (data.businessName) or.push({ businessName: { $regex: `^${escapeRegex(data.businessName)}$`, $options: 'i' } });
  if (data.name) or.push({ name: { $regex: `^${escapeRegex(data.name)}$`, $options: 'i' } });

  if (or.length === 0) return [];
  return CustomerModel.find({ $or: or }).limit(10);
}

const plainName = (name: string) => name.toLowerCase().replace(/^(mr|mrs|ms|dr|shri|smt)\.? /, '').replace(/[^a-z0-9\u0900-\u097f ]+/g, ' ').replace(/\s+/g, ' ').trim();
const plainAddress = (address = '') => address.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** "Rahul Sharma" and "Rahul S" or "Rahulsharma" look alike; "Rahul Sharma" and "Rahul Verma" don't. */
export function namesLookAlike(a: string, b: string): boolean {
  const [x, y] = [plainName(a), plainName(b)];
  if (!x || !y) return false;
  if (x.replace(/ /g, '') === y.replace(/ /g, '')) return true;
  const [xs, ys] = [x.split(' '), y.split(' ')];
  if (xs[0] !== ys[0] || xs[0].length < 3) return false;
  const [lastX, lastY] = [xs.slice(1).join(' '), ys.slice(1).join(' ')];
  return !lastX || !lastY || lastX.startsWith(lastY) || lastY.startsWith(lastX);
}

// An email typed for this many people is a placeholder, not a match.
const SHARED_EMAIL_LIMIT = 5;

export interface PossibleDuplicate {
  _id: string;
  customerCode: string;
  name: string;
  email?: string;
  city?: string;
  contacts: { mobile: string }[];
  reasons: string[];
}

/**
 * People who may be the same person as this customer under another mobile:
 * the same email, or a like-looking name at the same pincode. Only ever shown
 * to a person to judge; nothing joins two customers on its own.
 */
export async function findPossibleDuplicatesOf(key: string): Promise<PossibleDuplicate[]> {
  const phone = normalizePhone(key);
  const customer = await CityCallsCustomerModel.findOne({ deletedAt: null, ...(phone ? { phone } : { customerCode: key.trim().toUpperCase() }) }).lean();
  if (!customer) throw new NotFoundError('Customer not found');
  const others = { _id: { $ne: customer._id }, deletedAt: null };
  const [byEmail, nearby] = await Promise.all([
    customer.email ? CityCallsCustomerModel.find({ ...others, email: customer.email }).limit(SHARED_EMAIL_LIMIT + 1).lean() : [],
    customer.pincode && plainName(customer.name).length >= 3
      ? CityCallsCustomerModel.find({ ...others, pincode: customer.pincode, name: { $regex: escapeRegex(plainName(customer.name).split(' ')[0]), $options: 'i' } }).limit(100).lean()
      : [],
  ]);
  const found = new Map<string, PossibleDuplicate>();
  const add = (other: (typeof nearby)[number], reason: string) => {
    const row = found.get(other.phone) ?? {
      _id: String(other._id), customerCode: other.customerCode, name: other.name, email: other.email, city: other.city, contacts: [{ mobile: other.phone }], reasons: [],
    };
    row.reasons.push(reason);
    found.set(other.phone, row);
  };
  if (byEmail.length <= SHARED_EMAIL_LIMIT) for (const other of byEmail) add(other, 'Same email');
  for (const other of nearby) {
    if (!namesLookAlike(customer.name, other.name)) continue;
    const sameAddress = !!customer.address && plainAddress(customer.address) === plainAddress(other.address);
    add(other, sameAddress ? 'Similar name and same address' : 'Similar name and same pincode');
  }
  return [...found.values()].sort((a, b) => b.reasons.length - a.reasons.length).slice(0, 10);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Duplicate detection is surfaced automatically as a non-blocking warning on
// create, per the acceptance criteria in docs/02-product-requirement-document.md —
// staff sees potential matches but is never prevented from creating a genuinely
// new customer (false positives are more costly than a missed duplicate).
export async function createCustomer(data: {
  name: string;
  businessName?: string;
  gstin?: string;
  contacts: { name?: string; mobile: string; isPrimary: boolean }[];
  [key: string]: unknown;
}) {
  const primaryMobile = data.contacts.find((c) => c.isPrimary)?.mobile ?? data.contacts[0]?.mobile;
  const potentialDuplicates = await findDuplicates({
    mobile: primaryMobile,
    gstin: data.gstin,
    businessName: data.businessName,
    name: data.name,
  });

  const customer = await CustomerModel.create(data);
  return { customer, potentialDuplicates };
}

export async function updateCustomer(id: string, data: Record<string, unknown>) {
  const customer = await CustomerModel.findByIdAndUpdate(id, data, { new: true, runValidators: true });
  if (!customer) throw new NotFoundError('Customer not found');
  return customer;
}

export async function deleteCustomer(id: string) {
  const customer = await CustomerModel.findByIdAndDelete(id);
  if (!customer) throw new NotFoundError('Customer not found');
}

export async function addAddress(id: string, address: Record<string, unknown>) {
  const customer = await CustomerModel.findByIdAndUpdate(
    id,
    { $push: { addresses: address } },
    { new: true, runValidators: true }
  );
  if (!customer) throw new NotFoundError('Customer not found');
  return customer;
}

export async function updateAddress(customerId: string, addressId: string, data: Record<string, unknown>) {
  const customer = await CustomerModel.findById(customerId);
  if (!customer) throw new NotFoundError('Customer not found');

  const address = customer.addresses.id(addressId);
  if (!address) throw new NotFoundError('Address not found');

  Object.assign(address, data);
  await customer.save();
  return customer;
}

export async function deleteAddress(customerId: string, addressId: string) {
  const customer = await CustomerModel.findById(customerId);
  if (!customer) throw new NotFoundError('Customer not found');

  const address = customer.addresses.id(addressId);
  if (!address) throw new NotFoundError('Address not found');

  address.deleteOne();
  await customer.save();
  return customer;
}

// Aggregates a customer's activity across modules for the detail-page timeline.
// Calls/Leads/Service Requests/Invoices don't exist yet (Phases 3-6), so those
// sections return empty for now — the endpoint shape is final, the data fills in
// as each dependent module lands, per docs/manish/07-api-development-sequence.md.
export async function getCustomerHistory(id: string) {
  const customer = await CustomerModel.findById(id);
  if (!customer) throw new NotFoundError('Customer not found');

  const products = await CustomerProductModel.find({ customerId: id });

  return {
    customerId: id,
    products,
    calls: [], // Phase 3
    leads: [], // Phase 3
    serviceRequests: [], // Phase 4
    invoices: [], // Phase 6
    payments: [], // Phase 6
    feedback: [], // Phase 7
  };
}

export async function addProduct(customerId: string, data: Record<string, unknown>) {
  const customer = await CustomerModel.findById(customerId);
  if (!customer) throw new NotFoundError('Customer not found');
  return CustomerProductModel.create({ ...data, customerId });
}

export async function listProducts(customerId: string) {
  return CustomerProductModel.find({ customerId }).populate('brandId productTypeId');
}

// Per docs/17-security-and-audit.md §8: consent changes are audit-logged
// (who, when, from-what, to-what), not just a boolean flip.
export async function updateConsent(
  id: string,
  channel: 'whatsapp' | 'email' | 'sms',
  state: ConsentState,
  reason: string | undefined,
  actor: AccessTokenPayload
) {
  const customer = await CustomerModel.findById(id);
  if (!customer) throw new NotFoundError('Customer not found');

  const oldValue = customer.consent[channel];
  customer.consent[channel] = state;
  await customer.save();

  await logActivity({
    entityType: 'CONSENT',
    entityId: id,
    user: actor,
    action: 'CONSENT_CHANGED',
    module: 'customers',
    oldValue: { channel, state: oldValue },
    newValue: { channel, state },
    reason,
  });

  return customer;
}

// $addToSet/$pull rather than load-modify-save — avoids a duplicate-token
// race if the app calls this more than once in quick succession (e.g. app
// resume immediately after login), and needs no read step at all.
export async function registerFcmToken(id: string, token: string) {
  const customer = await CustomerModel.findByIdAndUpdate(id, { $addToSet: { fcmTokens: token } }, { new: true });
  if (!customer) throw new NotFoundError('Customer not found');
  return customer;
}

export async function unregisterFcmToken(id: string, token: string) {
  const customer = await CustomerModel.findByIdAndUpdate(id, { $pull: { fcmTokens: token } }, { new: true });
  if (!customer) throw new NotFoundError('Customer not found');
  return customer;
}
