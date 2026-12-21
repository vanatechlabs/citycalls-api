import { AccessTokenPayload } from './jwt';
import { isCustomerRole } from './ownCustomerScope';

// Anyone in the team — employee, technician, vendor staff, even an admin — can
// also be a CityCalls customer for personal bookings. A mobile number belongs
// to one User with one role, so signing in to the customer app with a staff
// number issues a customer *session* instead: the token acts as a plain
// CUSTOMER (own Customer record via findOrCreateOwnCustomer, customer
// permissions, Razorpay checkout) and carries none of the staff role's
// branch, team, vendor, employee or Menu Access powers. The same number keeps
// its normal staff session in the admin panel and field app.
export type Persona = 'CUSTOMER';

// Whether a sign-in gets a customer session: only when the customer app asks,
// and only for accounts that aren't customers already.
export function personaFor(role: string, asked?: Persona): Persona | undefined {
  return asked === 'CUSTOMER' && !isCustomerRole(role) ? 'CUSTOMER' : undefined;
}

// Everything a customer-session token is: the user's id and the CUSTOMER role.
export function asCustomer(sub: string): AccessTokenPayload {
  return { sub, role: 'CUSTOMER', persona: 'CUSTOMER' };
}

// The role a request runs as — CUSTOMER for a customer session on a staff account.
export function actsAsCustomer(persona: Persona | undefined, role: string): boolean {
  return persona === 'CUSTOMER' && !isCustomerRole(role);
}
