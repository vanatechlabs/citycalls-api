import { Types } from 'mongoose';
import { EmployeeModel, IEmployee } from './employees.model';
import type { CreateEmployeeInput, UpdateEmployeeInput } from './employees.validation';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { applyScopeFilter } from '../../lib/scopeFilter';
import { logActivity } from '../../lib/auditLog';
import { clearUserAccessCache } from '../../lib/userAccess';
import { DataScope } from '../users/users.types';
import { AccessTokenPayload } from '../../lib/jwt';
import { claimStaffPushToken, releaseStaffPushToken } from '../../lib/staffPushTokens';
import { employeeAppStatus } from '../auth/vendorAppAccess';
import { SessionModel } from '../auth/sessions.model';
import { assertPublicPhoto, fileUrls } from '../files/files.service';
import { claimPrivateFiles, moveApplicationFiles, PRIVATE_FILES } from '../files/privateFiles';
import { IdentityChange, identityChange, identityView, licenceView, PartnerIdentity } from '../onboarding/partnerIdentity';
import { papersOf, replacedPapers } from '../onboarding/partnerPapers';
import type { PaperReview } from '../onboarding/partner.validation';
import { PartnerProfile } from '../onboarding/partnerProfile';
import { buildPartnerProfile, certificateFileIds, legacyAvailability, legacySkills, plainProfile, profileAfterOldEdit } from '../onboarding/partnerProfile.service';
import { assertPlacement, setUserTeam } from '../organization/organization.service';
import { TeamModel } from '../organization/organization.model';
import { notifyPartner } from '../partner-notifications/partnerNotifications';
import { OPEN_JOB_STATUSES } from '../performance/partnerNumbers';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { CUSTOMER_ROLES, findUsersByMobile, VENDOR_ROLES } from '../users/mobile';
import { createPartnerLogin } from '../users/partnerLogin';
import { IUser, UserModel } from '../users/users.model';

interface ListParams {
  page: number;
  limit: number;
  branchId?: string;
  skill?: string;
  active?: boolean;
  q?: string;
}

const USER_FIELDS = 'name mobile email role status lastLoginAt';
/** Roles this screen may switch between. Office roles belong to Staff & Team Members. */
const EMPLOYEE_ROLES = ['EMPLOYEE', 'TECHNICIAN'];

type PopulatedUser = Pick<IUser, 'name' | 'mobile' | 'email' | 'role' | 'status' | 'lastLoginAt'> & { _id: Types.ObjectId };
type EmployeeRow = Omit<IEmployee, 'userId'> & { userId: PopulatedUser | null };

const idOf = (value: unknown): string => String((value as { _id?: unknown } | null | undefined)?._id ?? value ?? '');
const uniq = (values: string[]) => [...new Set(values)];

/** What the screens get: the record, the photo's address, and whether the person can sign in to the Vendor app. */
async function withStatus<T extends object>(rows: T[]) {
  const employees = rows as unknown as EmployeeRow[];
  const photos = await fileUrls(employees.map((e) => e.profilePhotoFileId));
  return employees.map((e) => ({
    ...e,
    photoUrl: photos.get(String(e.profilePhotoFileId)) ?? null,
    vendorApp: employeeAppStatus(e, e.userId),
  }));
}

export async function listEmployees(params: ListParams, scope: DataScope, user: AccessTokenPayload) {
  let filter: Record<string, unknown> = {};
  if (params.branchId) filter.branchId = params.branchId;
  if (params.skill) filter.$or = [{ skills: params.skill }, { 'partnerProfile.skillKeys': params.skill }];
  if (params.active !== undefined) filter.active = params.active;
  if (params.q) {
    const text = { $regex: params.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    filter.$and = [{ userId: { $in: await UserModel.find({ $or: [{ name: text }, { mobile: text }, { email: text }] }).distinct('_id') } }];
  }
  filter = applyScopeFilter(filter, scope, user, 'userId');

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    // The full address is on the detail only.
    EmployeeModel.find(filter).select('-exactAddress +identity').populate('userId', USER_FIELDS).sort({ _id: 1 }).skip(skip).limit(params.limit).lean(),
    EmployeeModel.countDocuments(filter),
  ]);
  return {
    // Of the ID details a list only needs to say how the licence stands.
    items: await withStatus(items.map(({ identity, ...e }) => ({ ...e, drivingLicence: licenceMark(identity) }))),
    meta: buildPaginationMeta(params.page, params.limit, total) };
}

const licenceMark = (identity?: PartnerIdentity) => {
  const licence = licenceView(identity?.drivingLicence);
  return licence && { status: licence.status, expiresAt: licence.expiresAt };
};

/** One employee with the masked ID details. Check the caller's scope on it before sending it. */
export async function getEmployee(id: string) {
  const employee = Types.ObjectId.isValid(id)
    ? await EmployeeModel.findById(id).select('+identity').populate('userId', USER_FIELDS).lean()
    : null;
  if (!employee) throw new NotFoundError('Employee not found');
  const [view] = await withStatus([employee]);
  return {
    ...view,
    identity: identityView(employee.identity),
    papers: papersOf({ identity: employee.identity, certificates: employee.partnerProfile?.certificates, photoUrl: view.photoUrl }),
    replacedPapers: replacedPapers(employee.identity),
  };
}

const OWN_FIELDS = [
  { path: 'userId', select: 'name mobile email' },
  { path: 'branchId', select: 'name code' },
  { path: 'subBranchId', select: 'name' },
  { path: 'teamId', select: 'name' },
];

export async function getOwnEmployee(userId: string) {
  const employee = await EmployeeModel.findOne({ userId }).populate(OWN_FIELDS);
  if (!employee) throw new NotFoundError('No employee record linked to this account');
  return employee;
}
// Self-only, so no role permission is needed (a missing employees.edit grant
// used to 403 here and the phone never got pushes). A technician without an
// Employee record yet keeps the token on their User instead of losing it.
export async function registerFcmToken(userId: string, token: string) {
  const storedOn = await claimStaffPushToken(userId, token);
  return { storedOn };
}

export async function unregisterFcmToken(userId: string, token: string) {
  await releaseStaffPushToken(userId, token);
  return null;
}

// ─── Adding someone ─────────────────────────────────────────────────────────

interface LoginForEmployee { user: IUser; how: string; undo: () => Promise<void> }

/** $set for what has a value, $unset for the rest. */
function placeUpdate(values: Record<string, unknown>) {
  const entries = Object.entries(values);
  const gone = entries.filter(([, value]) => !value).map(([key]) => [key, 1]);
  return { $set: Object.fromEntries(entries.filter(([, value]) => value)), ...(gone.length ? { $unset: Object.fromEntries(gone) } : {}) };
}

/** The older form: a login that exists becomes an employee. */
async function linkExistingLogin(input: CreateEmployeeInput, actor: AccessTokenPayload): Promise<LoginForEmployee> {
  const user = await UserModel.findById(input.userId);
  if (!user) throw new ValidationError([{ field: 'userId', code: 'USER_NOT_FOUND', message: 'This login no longer exists. Pick another one.' }]);
  if (await EmployeeModel.exists({ userId: user._id })) throw new ConflictError(`${user.name} is already an employee.`, 'ALREADY_EMPLOYEE');
  if (VENDOR_ROLES.includes(user.role)) throw new ConflictError(`${user.name} belongs to a vendor company, so they can't be a CityCalls employee with this login.`, 'VENDOR_LOGIN');
  const place = { branchId: input.branchId, subBranchId: input.subBranchId, teamId: input.teamId };
  // A customer's login can't open the Vendor app, so it is turned into a technician login.
  if (CUSTOMER_ROLES.includes(user.role)) {
    return createPartnerLogin({ name: input.name ?? user.name, mobile: user.mobile, email: input.email ?? user.email, role: input.role ?? 'TECHNICIAN', ...place, createdBy: actor.sub, account: user });
  }
  // A manager or office login keeps its own role and branch: those decide what they may see in the panel.
  if (!EMPLOYEE_ROLES.includes(user.role)) return { user, how: 'OFFICE', undo: async () => undefined };
  const before = { branchId: user.branchId, subBranchId: user.subBranchId, teamId: user.teamId };
  const move = async (to: Record<string, unknown>) => { await UserModel.updateOne({ _id: user._id }, placeUpdate(to)); clearUserAccessCache(user.id); };
  await move(place);
  return { user, how: 'LINKED', undo: () => move(before) };
}

const documentIds = (change: IdentityChange | undefined, profile: PartnerProfile | undefined) =>
  [...(change?.fileIds ?? []), ...(profile ? certificateFileIds(profile) : [])];

/** An approved application: the profile and the papers are already stored and checked. */
interface FromApplication { profile: PartnerProfile; identity?: PartnerIdentity; applicationId: unknown }

/**
 * One step: the login for the Vendor app and the employee record together.
 * When any part fails nothing is left behind.
 */
export async function createEmployee(input: CreateEmployeeInput, actor: AccessTokenPayload, application?: FromApplication) {
  // Everything that can be wrong is checked before anything is written.
  await assertPlacement(input);
  await assertPublicPhoto(input.profilePhotoFileId, 'EMPLOYEE_PHOTO');
  const profile = application ? application.profile : input.partnerProfile
    ? await buildPartnerProfile(input.partnerProfile, undefined, 'OFFICE')
    : input.skills?.length ? await profileAfterOldEdit(undefined, { skills: input.skills }) : undefined;
  const papers = !application && input.identity ? identityChange(input.identity) : undefined;
  const identity = application ? application.identity : papers?.fields;

  const login = input.userId
    ? await linkExistingLogin(input, actor)
    : await createPartnerLogin({
      name: input.name!, mobile: input.mobile!, email: input.email, role: input.role ?? 'TECHNICIAN',
      branchId: input.branchId, subBranchId: input.subBranchId, teamId: input.teamId, createdBy: actor.sub,
    });
  const employeeId = new Types.ObjectId();
  try {
    await EmployeeModel.create({
      _id: employeeId,
      userId: login.user._id,
      branchId: input.branchId, subBranchId: input.subBranchId, teamId: input.teamId,
      skills: profile ? await legacySkills(profile, input.skills) : [],
      certifications: uniq([...(profile?.certificates.map((c) => c.name) ?? []), ...(input.certifications ?? [])]),
      ...(profile?.workingDays.length ? { availability: legacyAvailability(profile) } : {}),
      ...(input.dailyCapacity ? { dailyCapacity: input.dailyCapacity } : {}),
      active: input.active ?? true,
      partnerProfile: profile,
      profilePhotoFileId: input.profilePhotoFileId,
      exactAddress: input.exactAddress, pincode: input.pincode, city: input.city, state: input.state,
      ...(identity && Object.keys(identity).length ? { identity } : {}),
    });
    if (!application) await claimPrivateFiles(documentIds(papers, profile), { entityType: PRIVATE_FILES.employee, entityId: employeeId.toString() }, actor);
    if (input.teamId) await setUserTeam(login.user.id, input.teamId);
    // Last, so nothing after it can fail and leave the papers with nobody.
    if (application) await moveApplicationFiles(application.applicationId, { entityType: PRIVATE_FILES.employee, entityId: employeeId });
  } catch (error) {
    await EmployeeModel.deleteOne({ _id: employeeId });
    if (input.teamId) await TeamModel.updateOne({ _id: input.teamId }, { $pull: { memberIds: login.user._id } });
    await login.undo();
    if ((error as { code?: number }).code === 11000) throw new ConflictError(`${login.user.name} is already an employee.`, 'ALREADY_EMPLOYEE');
    throw error;
  }

  const view = await getEmployee(employeeId.toString());
  await logActivity({
    entityType: 'EMPLOYEE', entityId: employeeId.toString(), user: actor, action: 'EMPLOYEE_CREATED', module: 'employees',
    newValue: { userId: login.user.id, login: login.how, role: view.userId?.role, branchId: input.branchId, subBranchId: input.subBranchId, teamId: input.teamId },
  });
  if (view.vendorApp.canSignIn && view.userId) {
    await notifyPartner({ event: 'PARTNER_ACCOUNT_ACTIVATED', applicationId: employeeId.toString(), mobile: view.userId.mobile, name: view.userId.name, userId: login.user.id });
  }
  return view;
}

// ─── Availability (the older on/off per weekday) ────────────────────────────

async function saveAvailability(filter: Record<string, unknown>, availability: { day: number; available: boolean }[]) {
  const employee = await EmployeeModel.findOne(filter).select('partnerProfile');
  if (!employee) return null;
  // Only for someone who has a profile: an empty one would hide that nobody filled it in.
  const saved = plainProfile(employee.partnerProfile);
  const profile = saved ? await profileAfterOldEdit(saved, { availability }) : undefined;
  return EmployeeModel.findByIdAndUpdate(employee._id, { $set: { availability, ...(profile ? { 'partnerProfile.workingDays': profile.workingDays } : {}) } }, { new: true, runValidators: true });
}

// Per docs/rohit/06-vendor-app-screen-list.md "Profile" — Availability
// toggle. Keyed by userId like getOwnEmployee — narrow, self-service only
// (see updateAvailabilitySchema for why this isn't just updateEmployee()).
export async function updateOwnAvailability(userId: string, availability: { day: number; available: boolean }[]) {
  const employee = await saveAvailability({ userId }, availability);
  if (!employee) throw new NotFoundError('No employee record linked to this account');
  return employee.populate(OWN_FIELDS);
}

export async function updateEmployeeAvailability(id: string, availability: { day: number; available: boolean }[]) {
  const employee = await saveAvailability({ _id: id }, availability);
  if (!employee) throw new NotFoundError('Employee not found');
  return employee;
}

// ─── Who may see and change whom ────────────────────────────────────────────

interface EmployeePlace { userId: unknown; branchId: unknown; subBranchId?: unknown; teamId?: unknown }

/** 404 for somebody else's branch, so ids can't be probed. */
export function assertEmployeeAccessInScope(employee: EmployeePlace, scope: DataScope, user: AccessTokenPayload): void {
  const mine = (value: unknown, own?: string) => !!own && idOf(value) === own;
  if (scope === 'ALL') return;
  if (scope === 'OWN' && mine(employee.userId, user.sub)) return;
  if (scope === 'BRANCH' && mine(employee.branchId, user.branchId)) return;
  if (scope === 'SUB_BRANCH' && mine(employee.subBranchId, user.subBranchId)) return;
  if (scope === 'TEAM' && mine(employee.teamId, user.teamId)) return;
  throw new NotFoundError('Employee not found');
}

/** The office changes a record. A technician holds employees.edit only for their own availability and phone token. */
export async function assertMayChangeEmployee(id: string, scope: DataScope, user: AccessTokenPayload): Promise<void> {
  if (scope === 'OWN') throw new ForbiddenError('Only the office can change employee details. Please ask them.');
  assertEmployeeAccessInScope(await getEmployee(id), scope, user);
}

// ─── Changing someone ───────────────────────────────────────────────────────

/** Name, email, mobile and role live on the login. Returns what to save there, after checking it. */
async function loginChanges(user: IUser, input: UpdateEmployeeInput): Promise<Partial<Pick<IUser, 'name' | 'email' | 'mobile' | 'role'>>> {
  const set: Partial<Pick<IUser, 'name' | 'email' | 'mobile' | 'role'>> = {};
  if (input.name && input.name !== user.name) set.name = input.name;
  if (input.email && input.email !== user.email) set.email = input.email;
  if (input.mobile && input.mobile !== user.mobile) {
    const other = (await findUsersByMobile(input.mobile)).find((u) => String(u._id) !== String(user._id));
    if (other) {
      throw new ConflictError(CUSTOMER_ROLES.includes(other.role)
        ? 'This mobile number already has a customer account, so it can\'t be given to this employee.'
        : `This mobile number already belongs to ${other.name}.`, 'MOBILE_IN_USE');
    }
    set.mobile = input.mobile;
  }
  if (input.role && input.role !== user.role) {
    if (![...EMPLOYEE_ROLES, ...CUSTOMER_ROLES].includes(user.role)) throw new ConflictError(`${user.name} has an office role. Change it in Staff & Team Members.`, 'OFFICE_ROLE');
    set.role = input.role;
  }
  return set;
}

async function saveLogin(user: IUser, set: Partial<Pick<IUser, 'role'>>, place?: { branchId: string; subBranchId?: string }): Promise<void> {
  // A manager's own branch decides what they see in the panel, so it isn't changed from here.
  const moved = place && EMPLOYEE_ROLES.includes(set.role ?? user.role) ? placeUpdate({ branchId: place.branchId, subBranchId: place.subBranchId }) : undefined;
  if (!Object.keys(set).length && !moved) return;
  try {
    await UserModel.updateOne({ _id: user._id }, { ...moved, $set: { ...set, ...moved?.$set } });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new ConflictError('This mobile number already belongs to someone else.', 'MOBILE_IN_USE');
    throw error;
  }
  clearUserAccessCache(user.id);
}

/** Only an employee whose login was deleted may get another one: jobs and history follow the login. */
async function assertMayRelink(before: { userId: unknown }, userId: string): Promise<void> {
  if (await UserModel.exists({ _id: before.userId })) throw new ConflictError('This employee already has a login. Change the mobile number instead of picking another login.', 'LOGIN_EXISTS');
  const next = await UserModel.findById(userId).select('role name').lean();
  if (!next || VENDOR_ROLES.includes(next.role)) throw new ValidationError([{ field: 'userId', code: 'USER_NOT_FOUND', message: 'This login can\'t be used for an employee.' }]);
  if (await EmployeeModel.exists({ userId })) throw new ConflictError(`${next.name} is already an employee.`, 'ALREADY_EMPLOYEE');
}

function pick<T extends object, K extends keyof T>(from: T, keys: K[]): Partial<Pick<T, K>> {
  return Object.fromEntries(keys.filter((key) => from[key] !== undefined).map((key) => [key, from[key]])) as Partial<Pick<T, K>>;
}

export async function updateEmployee(id: string, input: UpdateEmployeeInput, actor: AccessTokenPayload) {
  const before = await EmployeeModel.findById(id).select('+identity').lean();
  if (!before) throw new NotFoundError('Employee not found');
  if (input.userId && input.userId !== String(before.userId)) await assertMayRelink(before, input.userId);
  const user = await UserModel.findById(input.userId ?? before.userId);

  // Where they work. A sub-branch or team of the old branch can't come along to the new one.
  const oldPlace = { branchId: String(before.branchId), subBranchId: before.subBranchId?.toString(), teamId: before.teamId?.toString() };
  const branchId = input.branchId ?? oldPlace.branchId;
  const moves = branchId !== oldPlace.branchId;
  const stay = (value: string | null | undefined, old?: string) => (value === undefined ? (moves ? undefined : old) : value ?? undefined);
  const place = { branchId, subBranchId: stay(input.subBranchId, oldPlace.subBranchId), teamId: stay(input.teamId, oldPlace.teamId) };
  const placeChanged = moves || place.subBranchId !== oldPlace.subBranchId || place.teamId !== oldPlace.teamId;
  if (placeChanged) await assertPlacement(place, oldPlace);

  if (input.profilePhotoFileId !== String(before.profilePhotoFileId ?? '')) await assertPublicPhoto(input.profilePhotoFileId, 'EMPLOYEE_PHOTO');
  const saved = plainProfile(before.partnerProfile);
  const profile = input.partnerProfile
    ? await buildPartnerProfile(input.partnerProfile, saved, 'OFFICE')
    : input.skills ? await profileAfterOldEdit(saved, { skills: input.skills }) : undefined;
  const identity = input.identity ? identityChange(input.identity, before.identity) : undefined;
  const papers = identity?.update();
  const login = user ? await loginChanges(user, input) : {};
  // Certificate names typed before the profile existed stay in the old list.
  const oldNames = saved?.certificates.map((c) => c.name) ?? [];
  const typedNames = input.certifications ?? (before.certifications ?? []).filter((name) => !oldNames.includes(name));

  const set: Record<string, unknown> = {
    ...pick(input, ['dailyCapacity', 'active', 'profilePhotoFileId', 'exactAddress', 'pincode', 'city', 'state', 'userId']),
    ...(profile ? { partnerProfile: profile, skills: await legacySkills(profile, input.skills ?? before.skills) } : {}),
    ...(input.partnerProfile || input.certifications ? { certifications: uniq([...((profile ?? saved)?.certificates.map((c) => c.name) ?? []), ...typedNames]) } : {}),
    ...(input.partnerProfile?.workingDays && profile ? { availability: legacyAvailability(profile) } : {}),
    ...papers?.$set,
  };
  const where = placeChanged ? placeUpdate(place) : undefined;

  await claimPrivateFiles(documentIds(identity, input.partnerProfile ? profile : undefined), { entityType: PRIVATE_FILES.employee, entityId: id }, actor);
  if (user) await saveLogin(user, login, placeChanged ? place : undefined);
  await EmployeeModel.updateOne({ _id: id }, {
    ...papers, ...where,
    $set: { ...set, ...where?.$set },
    ...(papers?.$unset || where?.$unset ? { $unset: { ...papers?.$unset, ...where?.$unset } } : {}),
  }, { runValidators: true });
  if (user && place.teamId !== oldPlace.teamId) await setUserTeam(user.id, place.teamId);

  const switchedOff = input.active === false && before.active !== false;
  if (switchedOff && user) await endWorkSessions(user.id);
  await logActivity({
    entityType: 'EMPLOYEE', entityId: id, user: actor, action: 'EMPLOYEE_UPDATED', module: 'employees',
    // Which fields changed, never the ID numbers themselves.
    newValue: {
      fields: Object.keys(input), ...(placeChanged ? { place } : {}), ...(input.active !== undefined ? { active: input.active } : {}),
      ...(login.mobile ? { mobileChanged: true } : {}), ...(login.role ? { role: login.role } : {}),
    },
  });
  const openJobs = switchedOff ? await ServiceRequestModel.countDocuments({ assigneeType: 'EMPLOYEE', assigneeId: id, status: { $in: OPEN_JOB_STATUSES } }) : 0;
  return { employee: await getEmployee(id), openJobs };
}

/** The office looked at a paper. */
export async function reviewEmployeePaper(id: string, review: PaperReview, actor: AccessTokenPayload) {
  const { papers, userId } = await getEmployee(id);
  if (String(userId?._id) === actor.sub) throw new ForbiddenError('Someone else has to check your own papers');
  if (papers.find((p) => p.item === review.item)?.status === 'NOT_ADDED') throw new ConflictError('Add this paper before checking it', 'KYC_VALUE_MISSING');
  await EmployeeModel.updateOne({ _id: id }, { $set: { [`identity.checks.${review.item}`]: { status: review.status, ...(review.note ? { note: review.note } : {}), by: new Types.ObjectId(actor.sub), at: new Date() } } }, { runValidators: true });
  await logActivity({ entityType: 'EMPLOYEE', entityId: id, user: actor, action: 'PARTNER_PAPER_REVIEWED', module: 'employees', newValue: { ...review } });
  return getEmployee(id);
}

/** Signs a switched-off person out of the Vendor app. A customer session of the same number stays. */
export async function endWorkSessions(userId: string): Promise<void> {
  await SessionModel.updateMany({ userId, persona: { $exists: false }, revokedAt: { $exists: false } }, { $set: { revokedAt: new Date() } });
}

export async function deleteEmployee(id: string, actor: AccessTokenPayload) {
  const employee = await EmployeeModel.findById(id).populate<{ userId: PopulatedUser | null }>('userId', 'name').lean();
  if (!employee) throw new NotFoundError('Employee not found');
  const jobs = await ServiceRequestModel.countDocuments({ assigneeType: 'EMPLOYEE', assigneeId: id });
  if (jobs) throw new ConflictError(`${employee.userId?.name ?? 'This employee'} has ${jobs} job${jobs === 1 ? '' : 's'} in the history, so the record can't be deleted. Switch it off instead.`, 'EMPLOYEE_IN_USE');
  if (employee.userId) {
    await setUserTeam(String(employee.userId._id));
    await endWorkSessions(String(employee.userId._id));
  }
  await EmployeeModel.deleteOne({ _id: id });
  await logActivity({ entityType: 'EMPLOYEE', entityId: id, user: actor, action: 'EMPLOYEE_DELETED', module: 'employees', oldValue: { name: employee.userId?.name, branchId: employee.branchId } });
}
