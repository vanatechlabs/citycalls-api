import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { Types } from 'mongoose';
import { ConflictError, ValidationError } from '../../lib/errors';
import { clearUserAccessCache } from '../../lib/userAccess';
import { SessionModel } from '../auth/sessions.model';
import { EmployeeModel } from '../employees/employees.model';
import { normalizePhone } from '../customer-profiles/customerProfile.sync';
import { IUser, UserModel } from './users.model';
import { CUSTOMER_ROLES, findUsersByMobile } from './mobile';
import { Role } from './users.types';

// Gives a person a login for the Vendor app. One mobile number is one login:
// a number that already books as a customer is turned into a partner login
// and keeps its bookings, because those hang on the Customer record that
// points at this same user. The customer app then opens a customer session
// for them (lib/customerPersona).

export interface PartnerLoginInput {
  name: string;
  mobile: string;
  email?: string;
  role: Extract<Role, 'EMPLOYEE' | 'TECHNICIAN' | 'VENDOR_OWNER' | 'VENDOR_MANAGER' | 'VENDOR_TECHNICIAN'>;
  branchId?: string;
  subBranchId?: string;
  teamId?: string;
  vendorId?: string;
  createdBy?: string;
  /** The account the office picked, when it did: old spellings of a number aren't always found by the number. */
  account?: IUser;
}

export interface PartnerLogin {
  user: IUser;
  /** NEW: created now. UPGRADED: was a customer. LINKED: a field login that had no employee record. */
  how: 'NEW' | 'UPGRADED' | 'LINKED';
  /** Puts everything back when the next step fails. */
  undo: () => Promise<void>;
}

const ROLE_NAMES: Record<string, string> = {
  VENDOR_OWNER: 'the owner of a vendor company',
  VENDOR_MANAGER: 'the manager of a vendor company',
  VENDOR_TECHNICIAN: 'a technician of a vendor company',
};

const inUse = (message: string) => new ConflictError(message, 'MOBILE_IN_USE');

export async function createPartnerLogin(input: PartnerLoginInput): Promise<PartnerLogin> {
  const mobile = normalizePhone(input.mobile);
  if (!mobile) throw new ValidationError([{ field: 'mobile', code: 'INVALID_MOBILE', message: 'Enter a 10-digit mobile number' }]);
  const employeeRole = input.role === 'EMPLOYEE' || input.role === 'TECHNICIAN';
  const work = {
    role: input.role,
    name: input.name.trim(),
    ...(input.email ? { email: input.email.trim().toLowerCase() } : {}),
    ...(input.branchId ? { branchId: new Types.ObjectId(input.branchId) } : {}),
    ...(input.subBranchId ? { subBranchId: new Types.ObjectId(input.subBranchId) } : {}),
    ...(input.teamId ? { teamId: new Types.ObjectId(input.teamId) } : {}),
    ...(input.vendorId ? { vendorId: new Types.ObjectId(input.vendorId) } : {}),
  };

  const found = await findUsersByMobile(mobile);
  const picked = input.account && !found.some((u) => u.id === input.account!.id) ? [input.account] : [];
  const users = [...picked, ...found];
  const staff = users.find((u) => !CUSTOMER_ROLES.includes(u.role));
  if (staff) {
    // A technician login made in Staff & Team Members, still without an employee record.
    const linkable = employeeRole && ['EMPLOYEE', 'TECHNICIAN'].includes(staff.role);
    if (!linkable) {
      throw inUse(`This mobile number already belongs to ${staff.name} (${ROLE_NAMES[staff.role] ?? 'an office staff login'}). One number can have only one login.`);
    }
    if (await EmployeeModel.exists({ userId: staff._id })) throw new ConflictError(`${staff.name} is already an employee with this mobile number.`, 'ALREADY_EMPLOYEE');
  }
  const existing = staff ?? users[0];
  if (existing) {
    if (existing.status !== 'ACTIVE') throw new ConflictError(`This number belongs to ${existing.name}, whose login is switched off. Switch it on in Staff & Team Members first.`, 'USER_INACTIVE');
    // The unique number may be held by another (customer) login when old data has two.
    const keepMobile = users.some((u) => u !== existing && u.mobile === mobile) ? {} : { mobile };
    const before = { role: existing.role, name: existing.name, email: existing.email, mobile: existing.mobile, branchId: existing.branchId, subBranchId: existing.subBranchId, teamId: existing.teamId, vendorId: existing.vendorId };
    // Only while it is still the account we looked at, so two offices can't both take it.
    const user = await UserModel.findOneAndUpdate({ _id: existing._id, role: existing.role, status: 'ACTIVE' }, { $set: { ...work, ...keepMobile } }, { new: true });
    if (!user) throw inUse('This number was changed by someone else just now. Please try again.');
    const wasCustomer = CUSTOMER_ROLES.includes(before.role);
    const customerSessions = { userId: user._id, persona: { $exists: false }, revokedAt: { $exists: false } };
    const sessionIds = wasCustomer ? await SessionModel.find(customerSessions).distinct('_id') : [];
    // Phones signed in to the customer app stay customers there.
    if (sessionIds.length) await SessionModel.updateMany({ _id: { $in: sessionIds } }, { $set: { persona: 'CUSTOMER' } });
    clearUserAccessCache(user.id);
    return {
      user,
      how: wasCustomer ? 'UPGRADED' : 'LINKED',
      undo: async () => {
        const set = Object.fromEntries(Object.entries(before).filter(([, v]) => v !== undefined));
        const unset = Object.fromEntries(Object.entries(before).filter(([, v]) => v === undefined).map(([k]) => [k, 1]));
        await UserModel.updateOne({ _id: user._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
        if (sessionIds.length) await SessionModel.updateMany({ _id: { $in: sessionIds } }, { $unset: { persona: 1 } });
        clearUserAccessCache(user.id);
      },
    };
  }

  try {
    const user = await UserModel.create({
      ...work,
      mobile,
      // They sign in with an OTP; nobody knows this password.
      passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12),
      status: 'ACTIVE',
      createdBy: input.createdBy,
    });
    return {
      user,
      how: 'NEW',
      undo: async () => {
        await UserModel.deleteOne({ _id: user._id });
        clearUserAccessCache(user.id);
      },
    };
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw inUse('This mobile number was just registered. Please check the list and try again.');
    throw error;
  }
}
