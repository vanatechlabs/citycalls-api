import { EmployeeModel } from '../modules/employees/employees.model';
import { UserModel } from '../modules/users/users.model';
import { NotFoundError } from './errors';

// Push tokens for the CityCalls Field app. Company technicians keep theirs on
// their Employee record, everyone else (vendor staff, or a technician whose
// Employee record hasn't been made yet) on their User. Both endpoints
// (/employees/me/fcm-token and /auth/me/fcm-token) land here, so the app can
// call either one and the token is still saved.

export type StaffTokenHome = 'EMPLOYEE' | 'USER';

/**
 * Saves this phone's token for this account. A phone belongs to one account
 * at a time, so the token is taken off any other account first (shared phone,
 * or log out and log in as someone else).
 */
export async function claimStaffPushToken(userId: string, token: string): Promise<StaffTokenHome> {
  const user = await UserModel.exists({ _id: userId });
  if (!user) throw new NotFoundError('User not found');

  await Promise.all([
    EmployeeModel.updateMany({ userId: { $ne: userId }, fcmTokens: token }, { $pull: { fcmTokens: token } }),
    UserModel.updateMany({ _id: { $ne: userId }, fcmTokens: token }, { $pull: { fcmTokens: token } }),
  ]);

  const employee = await EmployeeModel.findOneAndUpdate({ userId }, { $addToSet: { fcmTokens: token } }, { new: true });
  if (employee) {
    // One home per token, so a send never counts the same phone twice.
    await UserModel.updateOne({ _id: userId }, { $pull: { fcmTokens: token } });
    return 'EMPLOYEE';
  }
  await UserModel.updateOne({ _id: userId }, { $addToSet: { fcmTokens: token } });
  return 'USER';
}

/** Removes this phone's token from this account (logout). */
export async function releaseStaffPushToken(userId: string, token: string): Promise<void> {
  await Promise.all([
    EmployeeModel.updateMany({ userId }, { $pull: { fcmTokens: token } }),
    UserModel.updateOne({ _id: userId }, { $pull: { fcmTokens: token } }),
  ]);
}

/** Every field-app phone saved for this account, wherever it is stored. */
export async function staffPushTokens(userId: string): Promise<string[]> {
  const [employee, user] = await Promise.all([
    EmployeeModel.findOne({ userId }).select('fcmTokens').lean(),
    UserModel.findById(userId).select('fcmTokens').lean(),
  ]);
  return [...new Set([...(employee?.fcmTokens ?? []), ...(user?.fcmTokens ?? [])])];
}

/** A token Firebase says is dead is dead for every account, so drop it everywhere. */
export async function dropDeadStaffTokens(tokens: string[]): Promise<void> {
  if (tokens.length === 0) return;
  await Promise.all([
    EmployeeModel.updateMany({ fcmTokens: { $in: tokens } }, { $pull: { fcmTokens: { $in: tokens } } }),
    UserModel.updateMany({ fcmTokens: { $in: tokens } }, { $pull: { fcmTokens: { $in: tokens } } }),
  ]);
}
