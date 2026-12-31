import { IUser, UserModel } from './users.model';
import { normalizePhone } from '../customer-profiles/customerProfile.sync';

// A person is found by their mobile, so it is stored one way: 10 digits.
// Older logins were saved as typed ("+91 98…", "098…"), which is why an
// employee could be in the panel and still be unknown at sign-in.

export const CUSTOMER_ROLES = ['CUSTOMER', 'BUSINESS_CUSTOMER'];
export const VENDOR_ROLES = ['VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN'];
/** Who the Vendor app is for. */
export const FIELD_APP_ROLES = ['EMPLOYEE', 'TECHNICIAN', ...VENDOR_ROLES];

/** 10 digits. A number that isn't an Indian mobile stays as typed, so odd old logins keep working. */
export const storedMobile = (value: string): string => normalizePhone(value) || value.trim();

/** Every spelling of one number: spaces, dashes, 0 or 91 in front. */
const anySpelling = (digits: string) => new RegExp(`^\\D*(?:91\\D*|0\\D*)?${digits.split('').join('\\D*')}\\D*$`);

/** Every login on this number, however it was saved. Normally one; old data can have two. */
export async function findUsersByMobile(mobile: string): Promise<IUser[]> {
  const digits = normalizePhone(mobile);
  if (!digits) return UserModel.find({ mobile: mobile.trim() });
  const exact = await UserModel.find({ mobile: { $in: [digits, `+91${digits}`, `91${digits}`, `0${digits}`] } });
  if (exact.some((u) => !CUSTOMER_ROLES.includes(u.role))) return exact;
  // Reads more than the index, so only when no staff login was found: an
  // employee saved with spaces, next to a customer made by an old sign-in.
  const loose = await UserModel.find({ mobile: anySpelling(digits), role: { $nin: CUSTOMER_ROLES } });
  return [...exact, ...loose];
}

/** The login an app should open. The customer app prefers the customer, everything else the person's work login. */
export function pickLogin(users: IUser[], app?: 'customer' | 'vendor'): IUser | null {
  const rank = (user: IUser) => {
    const customer = CUSTOMER_ROLES.includes(user.role);
    const kind = app === 'customer' ? (customer ? 2 : 1) : FIELD_APP_ROLES.includes(user.role) ? 2 : customer ? 0 : 1;
    return kind * 2 + (user.status === 'ACTIVE' ? 1 : 0);
  };
  return [...users].sort((a, b) => rank(b) - rank(a))[0] ?? null;
}
