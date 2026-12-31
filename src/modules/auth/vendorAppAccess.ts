import { AppError } from '../../lib/errors';
import { normalizePhone } from '../customer-profiles/customerProfile.sync';
import { EmployeeModel } from '../employees/employees.model';
import { VendorModel, VendorTechnicianModel } from '../vendors/vendors.model';
import { VendorSignupModel } from '../vendor-app/vendorApp.model';
import { CUSTOMER_ROLES, FIELD_APP_ROLES, VENDOR_ROLES, storedMobile } from '../users/mobile';

// Why someone can't use the Vendor app, in words they can act on. The same
// answer is given at sign-in and shown on the Employees screen.
export type VendorAppProblemCode =
  | 'NOT_A_PARTNER' | 'ACCOUNT_INACTIVE' | 'NOT_LINKED' | 'MOBILE_INVALID'
  | 'APPLICATION_PENDING' | 'APPLICATION_DOCUMENTS_REQUIRED' | 'APPLICATION_REJECTED';

export interface VendorAppProblem { code: VendorAppProblemCode; message: string }

const problem = (code: VendorAppProblemCode, message: string): VendorAppProblem => ({ code, message });

interface LoginLike { _id: unknown; role: string; status: string; vendorId?: unknown }

/** An employee record and its login, both already loaded. */
export function employeeSignInProblem(employee: { active?: boolean } | null, user: Pick<LoginLike, 'role' | 'status'> | null): VendorAppProblem | null {
  if (!user) return problem('NOT_LINKED', 'The login of this employee was removed.');
  if (user.status !== 'ACTIVE') return problem('ACCOUNT_INACTIVE', 'This login is switched off. Ask the office to switch it on again.');
  if (!['EMPLOYEE', 'TECHNICIAN'].includes(user.role)) return problem('NOT_A_PARTNER', 'This login has an office role, so it opens the admin panel and not the Vendor app.');
  if (!employee) return problem('NOT_LINKED', 'This login is not linked to an employee record yet. Ask the office to add you under Employees.');
  if (employee.active === false) return problem('ACCOUNT_INACTIVE', 'This employee is switched off. Ask the office to switch it on again.');
  return null;
}

/** For the Employees and team screens: can this person sign in, and if not, why. */
export interface VendorAppStatus { canSignIn: boolean; code?: VendorAppProblemCode; message?: string }

type PersonLogin = Pick<LoginLike, 'role' | 'status'> & { mobile?: string };

const statusOf = (found: VendorAppProblem | null, mobile?: string): VendorAppStatus => {
  const answer = found ?? (normalizePhone(mobile) ? null : problem('MOBILE_INVALID', 'The mobile number is not a valid 10-digit number, so no OTP can reach it. Correct it here.'));
  return answer ? { canSignIn: false, ...answer } : { canSignIn: true };
};

export const employeeAppStatus = (employee: { active?: boolean }, user: PersonLogin | null): VendorAppStatus =>
  statusOf(employeeSignInProblem(employee, user), user?.mobile);

/** Someone of a vendor company. `technician` is their entry on the team, for the technician role only. */
export function vendorLoginProblem(user: Pick<LoginLike, 'role' | 'status'> | null, vendor: { active?: boolean } | null, technician: { active?: boolean } | null): VendorAppProblem | null {
  if (!user) return problem('NOT_LINKED', 'The login of this person was removed.');
  if (user.status !== 'ACTIVE') return problem('ACCOUNT_INACTIVE', 'Your login is switched off. Ask the office to switch it on again.');
  if (!vendor) return problem('NOT_LINKED', 'Your login is not linked to a vendor company yet. Please call the office.');
  if (vendor.active === false) return problem('ACCOUNT_INACTIVE', 'Your company is switched off at CityCalls. Please call the office.');
  if (user.role !== 'VENDOR_TECHNICIAN') return null;
  if (!technician) return problem('NOT_LINKED', 'You are not on the technician list of your company yet. Ask your company to add you.');
  return technician.active === false ? problem('ACCOUNT_INACTIVE', 'Your company has switched off your login. Please ask them.') : null;
}

export const vendorPersonStatus = (user: PersonLogin | null, vendor: { active?: boolean } | null, technician: { active?: boolean } | null): VendorAppStatus =>
  statusOf(vendorLoginProblem(user, vendor, technician), user?.mobile);

async function vendorSignInProblem(user: LoginLike): Promise<VendorAppProblem | null> {
  const vendor = user.vendorId ? await VendorModel.findById(user.vendorId).select('active').lean() : null;
  const technician = vendor && user.role === 'VENDOR_TECHNICIAN' ? await VendorTechnicianModel.findOne({ userId: user._id, vendorId: vendor._id }).select('active').lean() : null;
  return vendorLoginProblem(user, vendor, technician);
}

/** null = they may sign in to the Vendor app. */
export async function vendorAppProblem(user: LoginLike | null, mobile: string): Promise<VendorAppProblem | null> {
  if (user && VENDOR_ROLES.includes(user.role)) return vendorSignInProblem(user);
  if (user && FIELD_APP_ROLES.includes(user.role)) {
    return employeeSignInProblem(await EmployeeModel.findOne({ userId: user._id }).select('active').lean(), user);
  }
  if (user && !CUSTOMER_ROLES.includes(user.role)) {
    return problem('NOT_A_PARTNER', 'This number has an office login. Use the admin panel, or ask the office to add you as a technician.');
  }
  // A stranger or a customer: maybe they applied and are waiting.
  const application = await VendorSignupModel.findOne({ mobile: storedMobile(mobile) }).sort({ createdAt: -1 }).select('status documentsRequest').lean();
  if (application?.status === 'PENDING') {
    return application.documentsRequest && !application.documentsRequest.receivedAt
      ? problem('APPLICATION_DOCUMENTS_REQUIRED', 'We need a few more documents before we can approve you. Check your application to see which ones.')
      : problem('APPLICATION_PENDING', 'Your application is waiting for approval. You can sign in as soon as the office approves it.');
  }
  if (application?.status === 'REJECTED') return problem('APPLICATION_REJECTED', 'Your application was not approved. Please call the office to know why.');
  return problem('NOT_A_PARTNER', 'This number is not registered as a technician or vendor. Check the number, or apply to join.');
}

export function throwVendorAppProblem(found: VendorAppProblem): never {
  throw new AppError(found.code === 'NOT_A_PARTNER' ? 404 : 403, found.message, [{ field: 'mobile', code: found.code, message: found.message }]);
}
