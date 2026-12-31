import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { UserModel, IUser } from '../users/users.model';
import { EmployeeModel } from '../employees/employees.model';
import { SessionModel } from './sessions.model';
import { checkOtp, sendOtp } from './otp.service';
import { PasswordResetModel } from './passwordReset.model';
import { RolePermissionModel } from '../config/rolePermissions.model';
import { menuGrantedPermissions } from '../../lib/menuGrants';
import { DataScope } from '../users/users.types';
import { signAccessToken, signRefreshToken, verifyRefreshToken } from '../../lib/jwt';
import { UnauthorizedError, NotFoundError, AppError } from '../../lib/errors';
import { env } from '../../config/env';
import { trigger } from '../../lib/notifications';
import { claimStaffPushToken, releaseStaffPushToken, staffPushTokens, dropDeadStaffTokens } from '../../lib/staffPushTokens';
import { isPushEnabled, sendPush } from '../../lib/pushAdapter';
import { Persona, personaFor, asCustomer, actsAsCustomer } from '../../lib/customerPersona';
import { findUsersByMobile, pickLogin, storedMobile } from '../users/mobile';
import { throwVendorAppProblem, vendorAppProblem } from './vendorAppAccess';

/** Which app is asking. Older apps don't say. */
export type SignInApp = 'customer' | 'vendor';

interface SessionMeta {
  device?: string;
  ipAddress?: string;
  // Asked for by the customer app (auth.controller sessionMeta).
  persona?: Persona;
}

interface AuthResult {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    name: string;
    role: IUser['role'];
    branchId?: string;
    vendorId?: string;
    // 'CUSTOMER' when a staff number signed in to the customer app.
    persona?: Persona;
  };
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function refreshExpiryDate(): Date {
  const match = /^(\d+)([smhd])$/.exec(env.jwtRefreshExpiresIn);
  const amount = match ? parseInt(match[1], 10) : 7;
  const unit = match ? match[2] : 'd';
  const unitMs: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  return new Date(Date.now() + amount * (unitMs[unit] ?? unitMs.d));
}

// expiresAt: omitted on login (a fresh JWT_REFRESH_EXPIRES_IN window); passed
// on refresh so rotated sessions keep the original login's deadline — the
// user is logged out JWT_REFRESH_EXPIRES_IN after logging in, not after their
// last activity.
async function issueTokens(user: IUser, meta: SessionMeta, expiresAt: Date = refreshExpiryDate()): Promise<AuthResult> {
  const persona = personaFor(user.role, meta.persona);
  const session = await SessionModel.create({
    userId: user._id,
    refreshTokenHash: 'pending',
    device: meta.device,
    ipAddress: meta.ipAddress,
    persona,
    expiresAt,
  });

  if (persona) {
    // Customer app on a staff number: a plain customer session (lib/customerPersona).
    const accessToken = signAccessToken(asCustomer(user._id.toString()));
    const refreshToken = signRefreshToken({ sub: user._id.toString(), sessionId: session._id.toString() });
    session.refreshTokenHash = hashToken(refreshToken);
    await session.save();
    return {
      accessToken,
      refreshToken,
      user: { id: user._id.toString(), name: user.name, role: 'CUSTOMER', persona },
    };
  }

  let employeeId: string | undefined;
  if (['EMPLOYEE', 'TECHNICIAN'].includes(user.role)) {
    const employee = await EmployeeModel.findOne({ userId: user._id }).select('_id');
    employeeId = employee?._id.toString();
  }

  const accessToken = signAccessToken({
    sub: user._id.toString(),
    role: user.role,
    branchId: user.branchId?.toString(),
    subBranchId: user.subBranchId?.toString(),
    teamId: user.teamId?.toString(),
    vendorId: user.vendorId?.toString(),
    employeeId,
  });
  const refreshToken = signRefreshToken({ sub: user._id.toString(), sessionId: session._id.toString() });

  session.refreshTokenHash = hashToken(refreshToken);
  await session.save();

  return {
    accessToken,
    refreshToken,
    user: {
      id: user._id.toString(),
      name: user.name,
      role: user.role,
      branchId: user.branchId?.toString(),
      vendorId: user.vendorId?.toString(),
    },
  };
}

// What a sign-in identifier looks up: an email (has "@"), a mobile number
// (digits) or otherwise a username.
export function loginLookup(identifier: string): { email: string } | { mobile: string } | { username: string } {
  const value = identifier.trim();
  if (value.includes('@')) return { email: value.toLowerCase() };
  if (/^\+?[\d\s()-]+$/.test(value)) return { mobile: storedMobile(value) };
  return { username: value.toLowerCase() };
}

export async function login(identifier: string, password: string, meta: SessionMeta, app?: SignInApp): Promise<AuthResult> {
  const lookup = loginLookup(identifier);
  // A mobile may be saved in an older spelling, so it is searched for differently.
  const found = 'mobile' in lookup ? pickLogin(await findUsersByMobile(lookup.mobile), app) : null;
  const user = 'mobile' in lookup
    ? found && await UserModel.findById(found._id).select('+passwordHash')
    : await UserModel.findOne(lookup).select('+passwordHash');

  if (!user || user.status !== 'ACTIVE') {
    throw new UnauthorizedError('Incorrect username/email/mobile or password');
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches) {
    throw new UnauthorizedError('Incorrect username/email/mobile or password');
  }
  if (app === 'vendor') await assertVendorApp(user, user.mobile);

  user.lastLoginAt = new Date();
  await user.save();

  return issueTokens(user, meta);
}

async function assertVendorApp(user: IUser | null, mobile: string): Promise<void> {
  const problem = await vendorAppProblem(user, mobile);
  if (problem) throwVendorAppProblem(problem);
}

export async function refresh(refreshToken: string, meta: SessionMeta): Promise<AuthResult> {
  let payload;
  try {
    payload = verifyRefreshToken(refreshToken);
  } catch {
    throw new UnauthorizedError('Invalid or expired refresh token');
  }

  const session = await SessionModel.findById(payload.sessionId);
  if (!session || session.revokedAt || session.expiresAt < new Date()) {
    throw new UnauthorizedError('Session no longer valid');
  }
  if (session.refreshTokenHash !== hashToken(refreshToken)) {
    // Token reuse/mismatch — revoke defensively.
    session.revokedAt = new Date();
    await session.save();
    throw new UnauthorizedError('Session no longer valid');
  }

  const user = await UserModel.findById(payload.sub);
  if (!user || user.status !== 'ACTIVE') {
    throw new UnauthorizedError('Account is no longer active');
  }

  // Rotate: revoke old session, issue a new one with the same login deadline
  // (and the same customer-app persona, if it had one).
  session.revokedAt = new Date();
  await session.save();

  return issueTokens(user, { ...meta, persona: session.persona }, session.expiresAt);
}

export async function logout(refreshToken: string): Promise<void> {
  try {
    const payload = verifyRefreshToken(refreshToken);
    await SessionModel.findByIdAndUpdate(payload.sessionId, { revokedAt: new Date() });
  } catch {
    // Already invalid/expired — logout is idempotent, nothing more to do.
  }
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 12);
}

export async function requestOtp(typedMobile: string, app?: SignInApp): Promise<void> {
  const mobile = storedMobile(typedMobile);
  // The Vendor app never makes accounts: say what is wrong before a code is sent.
  if (app === 'vendor') await assertVendorApp(pickLogin(await findUsersByMobile(mobile), app), mobile);
  await sendOtp(mobile, 'LOGIN');
}

export async function verifyOtp(typedMobile: string, otp: string, meta: SessionMeta, app?: SignInApp): Promise<AuthResult> {
  const mobile = storedMobile(typedMobile);
  const answer = await checkOtp(mobile, otp, 'LOGIN');
  if (answer === 'EXPIRED') throw new UnauthorizedError('OTP expired or not found. Please request a new one.');
  if (answer === 'TOO_MANY') throw new UnauthorizedError('Too many incorrect attempts. Please request a new OTP.');
  if (answer === 'WRONG') throw new UnauthorizedError('Incorrect OTP');

  let user = pickLogin(await findUsersByMobile(mobile), app);
  if (app === 'vendor') await assertVendorApp(user, mobile);
  // A first booking makes the customer's account. Vendor apps from before
  // `app` was sent also land here and are refused by the app itself.
  if (!user) {
    const placeholderPasswordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
    user = await UserModel.create({
      name: 'Customer',
      mobile,
      passwordHash: placeholderPasswordHash,
      role: 'CUSTOMER',
      status: 'ACTIVE',
    });
  }
  if (user.status !== 'ACTIVE') {
    throw new UnauthorizedError('Account is no longer active');
  }

  user.lastLoginAt = new Date();
  await user.save();

  return issueTokens(user, meta);
}

export async function requestPasswordReset(identifier: string): Promise<void> {
  const user = identifier.includes('@')
    ? await UserModel.findOne({ email: identifier.toLowerCase() })
    : pickLogin(await findUsersByMobile(identifier));
  if (!user) return;

  const token = crypto.randomBytes(32).toString('hex');
  await PasswordResetModel.create({
    userId: user._id,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1 hour
  });

  const resetUrl = `${env.corsAllowedOrigins[0]}/reset-password?token=${token}`;
  await trigger('PASSWORD_RESET', {
    recipient: { userId: user._id.toString(), email: user.email, mobile: user.mobile },
    variables: { token, userId: user._id.toString(), resetUrl },
  });
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  const tokenHash = hashToken(token);
  const record = await PasswordResetModel.findOne({ tokenHash, usedAt: { $exists: false } });
  if (!record || record.expiresAt < new Date()) {
    throw new AppError(400, 'Invalid or expired reset link', [
      { field: 'token', code: 'INVALID_RESET_TOKEN', message: 'This reset link is invalid or has expired' },
    ]);
  }

  const user = await UserModel.findById(record.userId);
  if (!user) throw new NotFoundError('Account not found');

  user.passwordHash = await hashPassword(newPassword);
  await user.save();

  record.usedAt = new Date();
  await record.save();

  // Forced logout on password change — revoke every active session (docs/17-security-and-audit.md §9).
  await SessionModel.updateMany({ userId: user._id, revokedAt: { $exists: false } }, { revokedAt: new Date() });
}

// A customer session (staff number in the customer app) sees and signs out
// only its customer-app devices — "Sign out of all devices" there mustn't end
// the same person's admin or field-app work sessions.
function sessionFilter(userId: string, persona?: Persona) {
  return persona === 'CUSTOMER' ? { userId, persona: 'CUSTOMER' } : { userId };
}

export async function listSessions(userId: string, persona?: Persona) {
  return SessionModel.find({ ...sessionFilter(userId, persona), revokedAt: { $exists: false }, expiresAt: { $gt: new Date() } })
    .select('-refreshTokenHash')
    .sort({ createdAt: -1 });
}

export async function revokeSession(userId: string, sessionId: string, persona?: Persona): Promise<void> {
  const session = await SessionModel.findOne({ _id: sessionId, ...sessionFilter(userId, persona) });
  if (!session) throw new NotFoundError('Session not found');
  session.revokedAt = new Date();
  await session.save();
}

export async function revokeAllSessions(userId: string, persona?: Persona): Promise<void> {
  await SessionModel.updateMany({ ...sessionFilter(userId, persona), revokedAt: { $exists: false } }, { revokedAt: new Date() });
}
export async function getMe(userId: string, persona?: Persona) {
  const user = await UserModel.findById(userId);
  if (!user) throw new NotFoundError('User not found');

  if (actsAsCustomer(persona, user.role)) {
    // Customer session on a staff number: only what a customer sees — no
    // staff role, branch, vendor or Menu Access (lib/customerPersona).
    const grants = await RolePermissionModel.find({ role: 'CUSTOMER' }).lean();
    const permissions: Record<string, Record<string, DataScope>> = {};
    for (const g of grants) {
      permissions[g.module] = permissions[g.module] ?? {};
      permissions[g.module][g.action] = g.dataScope;
    }
    return {
      _id: user._id,
      name: user.name,
      mobile: user.mobile,
      email: user.email,
      role: 'CUSTOMER',
      status: user.status,
      persona: 'CUSTOMER' as const,
      permissions,
    };
  }

  const grants = await RolePermissionModel.find({ role: user.role }).lean();
  const permissions: Record<string, Record<string, DataScope>> = {};
  for (const g of grants) {
    permissions[g.module] = permissions[g.module] ?? {};
    permissions[g.module][g.action] = g.dataScope;
  }
  // Menus ticked for them in Menu Access bring their modules too (lib/menuGrants).
  if (Array.isArray(user.menuAccess) && user.role !== 'SUPER_ADMIN') {
    for (const g of menuGrantedPermissions(user.menuAccess)) {
      permissions[g.module] = permissions[g.module] ?? {};
      permissions[g.module][g.action] ??= 'ALL';
    }
  }

  const obj = user.toObject();
  delete (obj as { passwordHash?: string }).passwordHash;
  return { ...obj, permissions };
}

// Field app push tokens (vendor staff, and technicians too): see
// lib/staffPushTokens.ts for where each one is kept.
export async function registerUserFcmToken(userId: string, token: string): Promise<void> {
  await claimStaffPushToken(userId, token);
}

export async function unregisterUserFcmToken(userId: string, token: string): Promise<void> {
  await releaseStaffPushToken(userId, token);
}

export interface TestPushResult {
  firebaseReady: boolean;
  /** Field-app phones saved for this account. */
  devices: number;
  /** Whether the phone asking is one of them (null when it didn't send its token). */
  thisPhoneSaved: boolean | null;
  delivered: number;
  failed: number;
  /** Plain-words reason when nothing arrived, else null. */
  reason: string | null;
}

const TEST_PUSH_ERRORS: Record<string, string> = {
  'messaging/sender-id-mismatch': 'This app build belongs to a different Firebase project than the server key.',
  'messaging/mismatched-credential': 'This app build belongs to a different Firebase project than the server key.',
  'messaging/registration-token-not-registered': 'This phone\'s saved token has expired.',
  'messaging/invalid-registration-token': 'This phone\'s saved token is not valid.',
  'messaging/third-party-auth-error': 'Firebase could not reach the phone service.',
};

/** Sends a test notification to the caller's own field-app phones and says what happened. */
export async function sendTestPushToSelf(userId: string, token?: string): Promise<TestPushResult> {
  const tokens = await staffPushTokens(userId);
  const base = {
    firebaseReady: isPushEnabled(),
    devices: tokens.length,
    thisPhoneSaved: token ? tokens.includes(token) : null,
    delivered: 0,
    failed: 0,
  };
  if (!base.firebaseReady) {
    return { ...base, reason: 'Notifications are off on the server: the Firebase key is not set. Ask your admin to upload it on the Notifications page.' };
  }
  if (tokens.length === 0) {
    return { ...base, reason: 'No phone is saved for this account yet. Tap Fix and allow notifications.' };
  }
  try {
    const result = await sendPush({
      tokens,
      title: 'CityCalls test ✅',
      body: 'Notifications are working on this phone.',
      data: { triggerKey: 'PUSH_TEST' },
    });
    await dropDeadStaffTokens(result.invalidTokens);
    const out = { ...base, delivered: result.successCount, failed: result.failureCount };
    if (result.successCount === 0) {
      const why = (result.errorCodes ?? []).map((c) => TEST_PUSH_ERRORS[c] ?? c).join(' ');
      return { ...out, reason: `Firebase did not deliver it. ${why || 'Unknown error.'} Tap Fix to save this phone again.`.trim() };
    }
    if (base.thisPhoneSaved === false) {
      return { ...out, reason: 'Sent to your other phone, but this phone is not saved. Tap Fix.' };
    }
    return { ...out, reason: null };
  } catch (error) {
    return { ...base, reason: `Firebase send failed: ${error instanceof Error ? error.message : 'unknown error'}`.slice(0, 300) };
  }
}
