import { VendorInvoiceModel, VendorPayoutModel } from './vendorFinance.model';
import { VendorModel, VendorTechnicianModel, KYC_ITEMS, IVendor, IVendorTechnician } from './vendors.model';
import { Types } from 'mongoose';
import type { CreateVendorInput, InviteTechnicianInput, UpdateTechnicianInput, UpdateVendorInput } from './vendors.validation';
import { NotFoundError, ForbiddenError, ConflictError, ValidationError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { AccessTokenPayload } from '../../lib/jwt';
import { DataScope } from '../users/users.types';
import { vendorPersonStatus } from '../auth/vendorAppAccess';
import { SessionModel } from '../auth/sessions.model';
import { endWorkSessions } from '../employees/employees.service';
import { assertPublicPhoto, fileUrls } from '../files/files.service';
import { claimPrivateFiles, PRIVATE_FILES } from '../files/privateFiles';
import { maskedBank, saveOfficeBankDetails } from '../onboarding/bankChange.service';
import { VendorBankChangeModel } from '../onboarding/bankChange.model';
import { identityChange, identityView, isMasked, licenceView, maskAccount, maskPan } from '../onboarding/partnerIdentity';
import { papersOf, replacedPapers } from '../onboarding/partnerPapers';
import { PartnerProfile } from '../onboarding/partnerProfile';
import { buildPartnerProfile, certificateFileIds, legacySkills, plainProfile, profileAfterOldEdit } from '../onboarding/partnerProfile.service';
import type { PaperReview, PartnerProfileInput } from '../onboarding/partner.validation';
import { notifyPartner } from '../partner-notifications/partnerNotifications';
import { OPEN_JOB_STATUSES, partnerNumbers } from '../performance/partnerNumbers';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { CUSTOMER_ROLES, findUsersByMobile, VENDOR_ROLES } from '../users/mobile';
import { createPartnerLogin } from '../users/partnerLogin';
import { IUser, UserModel } from '../users/users.model';

interface ListParams {
  page: number;
  limit: number;
  pinCode?: string;
  businessCategory?: string;
  active?: boolean;
  blacklisted?: boolean;
  q?: string;
}

/** Who is asking, and what they may do. `office`: head-office staff; everyone else here is the vendor. */
export interface VendorActor { user: AccessTokenPayload; office: boolean; mayApproveBank: boolean }

const isVendorRole = (user: AccessTokenPayload) => VENDOR_ROLES.includes(user.role);
/** The owner and the manager look after their company. Its technicians don't. */
const RUNS_COMPANY = ['VENDOR_OWNER', 'VENDOR_MANAGER'];

/** What any screen gets: account number and PAN are never in full, and only the owner and the office see the bank details at all. */
function vendorView<T extends object>(vendor: T, user: AccessTokenPayload) {
  const { bankDetails, pan, identity: _identity, ...rest } = vendor as Partial<IVendor>;
  void _identity;
  const bank = isVendorRole(user) && user.role !== 'VENDOR_OWNER' ? null : maskedBank(bankDetails);
  return { ...(rest as Omit<T, 'bankDetails' | 'pan' | 'identity'>), ...(pan ? { pan: maskPan(pan) } : {}), ...(bank ? { bankDetails: bank } : {}) };
}

export async function listVendors(params: ListParams, scope: DataScope, user: AccessTokenPayload) {
  const filter: Record<string, unknown> = {};
  if (params.pinCode) filter['serviceAreas.pinCodes'] = params.pinCode;
  if (params.businessCategory) filter['partnerProfile.businessCategories'] = params.businessCategory;
  if (params.active !== undefined) filter.active = params.active;
  if (params.blacklisted !== undefined) filter.blacklisted = params.blacklisted;
  if (params.q) {
    const text = { $regex: params.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    filter.$or = [{ companyName: text }, { 'contactPersons.name': text }, { 'contactPersons.mobile': text }];
  }
  // A vendor's own people only ever see their own company, never the full
  // vendor directory, whatever scope their role was given.
  if (isVendorRole(user)) filter._id = user.vendorId ?? null;
  else if (scope === 'VENDOR' || scope === 'OWN' || scope === 'TEAM') throw new ForbiddenError(`Role ${user.role} is not permitted to access vendor records`);

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    VendorModel.find(filter).skip(skip).limit(params.limit).sort({ createdAt: -1 }).lean(),
    VendorModel.countDocuments(filter),
  ]);
  return { items: items.map((v) => vendorView(v, user)), meta: buildPaginationMeta(params.page, params.limit, total) };
}

/**
 * A vendor's owner and manager may only touch their own company, a vendor's
 * technician not even that. Office staff of a branch may read every vendor
 * (vendors don't belong to a branch) and change none.
 */
export async function assertVendorAccessInScope(vendorId: string, scope: DataScope, user: AccessTokenPayload, use: 'READ' | 'WRITE' = 'WRITE'): Promise<void> {
  if (isVendorRole(user)) {
    if (!RUNS_COMPANY.includes(user.role)) throw new ForbiddenError('Only the owner or manager of the company can open this');
    if (!user.vendorId || user.vendorId !== vendorId) throw new NotFoundError('Vendor not found');
    return;
  }
  if (scope === 'ALL') return;
  if (use === 'READ' && (scope === 'BRANCH' || scope === 'SUB_BRANCH')) return;
  throw new ForbiddenError(`Role ${user.role} is not permitted to access vendor records`);
}

async function findVendor(id: string, more = '') {
  const vendor = Types.ObjectId.isValid(id) ? await VendorModel.findById(id).select(more).lean() : null;
  if (!vendor) throw new NotFoundError('Vendor not found');
  return vendor;
}

/** Papers of the company and its owner: for the owner and the office, not for the manager. */
export function vendorPapers(vendor: Pick<IVendor, 'identity' | 'kyc' | 'pan' | 'gst' | 'bankDetails' | 'partnerProfile'>) {
  return {
    identity: { ...identityView(vendor.identity), panMasked: maskPan(vendor.pan) },
    papers: papersOf({
      identity: vendor.identity, certificates: vendor.partnerProfile?.certificates,
      vendor: { kyc: vendor.kyc, panMasked: maskPan(vendor.pan), gst: vendor.gst ?? '', account: maskAccount(vendor.bankDetails?.accountNumber), showBank: true },
    }),
  };
}

export async function getVendor(id: string, user: AccessTokenPayload) {
  const vendor = await findVendor(id, '+identity');
  const [people, bankChangePending] = await Promise.all([
    UserModel.find({ vendorId: id, role: { $in: RUNS_COMPANY } }).select('name mobile email role status lastLoginAt').sort({ createdAt: 1 }).lean(),
    VendorBankChangeModel.exists({ vendorId: id, status: 'PENDING' }),
  ]);
  return {
    ...vendorView(vendor, user),
    ...(isVendorRole(user) && user.role !== 'VENDOR_OWNER' ? {} : vendorPapers(vendor)),
    ...(isVendorRole(user) ? {} : { replacedPapers: replacedPapers(vendor.identity) }),
    /** Who runs the company in the Vendor app. Empty = nobody can sign in for it yet. */
    logins: people.map((p) => ({ _id: String(p._id), name: p.name, mobile: p.mobile, email: p.email, role: p.role, lastLoginAt: p.lastLoginAt ?? null, vendorApp: vendorPersonStatus(p, vendor, null) })),
    bankChangePending: !!bankChangePending,
  };
}

// ─── Profile and the older fields next to it ────────────────────────────────

/** Office: anything. The vendor: only the kinds of work the office approved the company for. */
async function profileFrom(input: { partnerProfile?: PartnerProfileInput; skills?: string[]; pinCodes?: string[] }, saved: PartnerProfile | undefined, office: boolean, approved: string[]) {
  const limit = office ? undefined : approved;
  if (input.partnerProfile) return buildPartnerProfile(input.partnerProfile, saved, office ? 'OFFICE' : 'PARTNER', limit);
  if (input.skills || input.pinCodes) return profileAfterOldEdit(saved, { skills: input.skills, pinCodes: input.pinCodes }, limit);
  return undefined;
}

/** `own`: what the record already names. The manager can't use any other paper of the company, e.g. the owner's. */
const claimPapers = (profile: PartnerProfile | undefined, vendorId: string, user: AccessTokenPayload, pictures: string[] = [], own: string[] = []) =>
  claimPrivateFiles([...(profile ? certificateFileIds(profile) : []), ...pictures], { entityType: PRIVATE_FILES.vendor, entityId: vendorId }, user, user.role === 'VENDOR_MANAGER' ? own : undefined);
const certificatesOf = (saved?: PartnerProfile) => (saved ? certificateFileIds(saved) : []);

const audit = (action: string, vendorId: string, user: AccessTokenPayload, newValue: Record<string, unknown>) =>
  logActivity({ entityType: 'VENDOR', entityId: vendorId, user, action, module: 'vendors', newValue });

// ─── Adding a company ───────────────────────────────────────────────────────

async function addOwnerLogin(vendorId: string, owner: NonNullable<CreateVendorInput['ownerLogin']>, user: AccessTokenPayload) {
  const login = await createPartnerLogin({ ...owner, role: 'VENDOR_OWNER', vendorId, createdBy: user.sub });
  await audit('VENDOR_OWNER_LOGIN_ADDED', vendorId, user, { userId: login.user.id, login: login.how });
  await notifyPartner({ event: 'PARTNER_ACCOUNT_ACTIVATED', applicationId: vendorId, mobile: login.user.mobile, name: login.user.name, userId: login.user.id });
}

export async function createVendor(input: CreateVendorInput, actor: VendorActor) {
  const { ownerLogin, partnerProfile, bankDetails, pan, identity, ...fields } = input;
  if (isMasked(pan)) throw new ValidationError([{ field: 'pan', code: 'INVALID_PAN', message: 'Enter the full PAN' }]);
  const pinCodes = fields.serviceAreas.pinCodes;
  const profile = await profileFrom({ partnerProfile, ...(fields.skills.length ? { skills: fields.skills } : {}), ...(pinCodes.length ? { pinCodes } : {}) }, undefined, true, []);
  const _id = new Types.ObjectId();
  const id = _id.toString();
  const papers = identity ? identityChange(identity) : undefined;
  await claimPapers(profile, id, actor.user, papers?.fileIds);
  await VendorModel.create({
    ...fields, _id, ...(pan ? { pan } : {}),
    ...(papers && Object.keys(papers.fields).length ? { identity: papers.fields } : {}),
    ...(profile ? { partnerProfile: profile, ...await olderFields(profile, input, []) } : {}),
  });
  try {
    if (bankDetails) await saveOfficeBankDetails(id, bankDetails, actor.user, actor.mayApproveBank);
    if (ownerLogin) await addOwnerLogin(id, ownerLogin, actor.user);
  } catch (error) {
    await VendorModel.deleteOne({ _id });
    await VendorBankChangeModel.deleteMany({ vendorId: _id });
    throw error;
  }
  await audit('VENDOR_CREATED', id, actor.user, { companyName: input.companyName, ownerLogin: !!ownerLogin });
  return getVendor(id, actor.user);
}

/** `skills` and `serviceAreas` for older screens and apps, saying the same as the profile. */
async function olderFields(profile: PartnerProfile, input: { partnerProfile?: PartnerProfileInput; skills?: string[] }, savedSkills: string[]) {
  return {
    skills: await legacySkills(profile, input.skills ?? savedSkills),
    ...(input.partnerProfile?.preferredPincodes ? { serviceAreas: { pinCodes: profile.preferredPincodes } } : {}),
  };
}

// ─── Changing a company ─────────────────────────────────────────────────────

// A KYC item the office already checked goes back to PENDING when the value
// it vouched for changes. Bank details have their own way (bankChange.service).
type CheckedFields = Partial<Pick<IVendor, 'gst' | 'pan' | 'agreement'>>;
const KYC_FIELD_OF: Record<'gst' | 'pan' | 'agreement', (v: CheckedFields) => string> = {
  gst: (v) => v.gst ?? '',
  pan: (v) => v.pan ?? '',
  agreement: (v) => v.agreement?.url ?? '',
};

/** What only the office decides about a vendor. */
const OFFICE_FIELDS = ['companyName', 'active', 'agreement', 'commissionModel', 'commissionRate', 'serviceCommissionRates', 'servicesOffered', 'ownerLogin'] as const;

export async function updateVendor(id: string, input: UpdateVendorInput, actor: VendorActor) {
  const { user, office } = actor;
  if (!office) {
    if (input.bankDetails) throw new ForbiddenError('Change the bank details under "Bank details" in the app. It needs a code and our approval.');
    if (OFFICE_FIELDS.some((field) => input[field] !== undefined)) throw new ForbiddenError('Only the office can change this. Please call us.');
    if (input.identity && user.role !== 'VENDOR_OWNER') throw new ForbiddenError('Only the owner can change the papers of the company');
  }
  const before = await findVendor(id, '+identity');
  const { bankDetails, ownerLogin, partnerProfile, pan, identity, ...fields } = input;
  const saved = plainProfile(before.partnerProfile);
  const same = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((v) => b.includes(v));
  // A form sends the older fields along unchanged; only a real change moves the profile.
  const skills = fields.skills && !same(fields.skills, before.skills) ? fields.skills : undefined;
  const pinCodes = fields.serviceAreas && !same(fields.serviceAreas.pinCodes, before.serviceAreas?.pinCodes) ? fields.serviceAreas.pinCodes : undefined;
  const profile = await profileFrom({ partnerProfile, skills, pinCodes }, saved, office, saved?.businessCategories ?? []);

  const set: Record<string, unknown> = {
    ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
    // The masked PAN of the screen coming back means "not changed".
    ...(pan && !isMasked(pan) ? { pan } : {}),
    ...(profile ? { partnerProfile: profile, ...await olderFields(profile, { partnerProfile, skills: fields.skills }, before.skills) } : {}),
  };
  const papers = identity ? identityChange(identity, before.identity) : undefined;
  const { $set: paperSet, ...paperMoves } = papers?.update({ saved: before.kyc, path: 'kyc' }) ?? { $set: {} };
  Object.assign(set, paperSet);
  // A new GST certificate is looked at again too. The bank check is about the account, and payments depend on it.
  if (papers?.changed.includes('gst') && before.kyc?.gst) set['kyc.gst'] = { status: 'PENDING', note: 'Changed after review', at: new Date() };
  for (const item of KYC_ITEMS) {
    if (item === 'bank' || !(item in set) || !before.kyc?.[item]) continue;
    if (KYC_FIELD_OF[item](before) !== KYC_FIELD_OF[item](set as CheckedFields)) set[`kyc.${item}`] = { status: 'PENDING', note: 'Changed after review', at: new Date() };
  }
  if (partnerProfile || papers) await claimPapers(partnerProfile ? profile : undefined, id, user, papers?.fileIds, certificatesOf(saved));
  if (ownerLogin) await addOwnerLogin(id, ownerLogin, user);
  await VendorModel.updateOne({ _id: id }, { ...paperMoves, $set: set }, { runValidators: true });
  const bank = bankDetails ? await saveOfficeBankDetails(id, bankDetails, user, actor.mayApproveBank) : undefined;

  const switchedOff = input.active === false && before.active !== false;
  if (switchedOff) await endCompanySessions(id);
  // Which fields, never the numbers themselves.
  await audit('VENDOR_UPDATED', id, user, { fields: Object.keys(input), ...(input.active !== undefined ? { active: input.active } : {}) });
  return { vendor: await getVendor(id, user), bank, openJobs: switchedOff ? await openJobsOf(id) : 0 };
}

const openJobsOf = (vendorId: string) => ServiceRequestModel.countDocuments({ assigneeType: 'VENDOR', assigneeId: vendorId, status: { $in: OPEN_JOB_STATUSES } });

/** Signs everyone of the company out of the Vendor app. Their customer sessions stay. */
async function endCompanySessions(vendorId: string): Promise<void> {
  const people = await UserModel.find({ vendorId }).distinct('_id');
  await SessionModel.updateMany({ userId: { $in: people }, persona: { $exists: false }, revokedAt: { $exists: false } }, { $set: { revokedAt: new Date() } });
}

/** Only a company nobody has worked with yet. Anything else is switched off, so its jobs and payments keep their name. */
export async function deleteVendor(id: string, user: AccessTokenPayload) {
  const vendor = await findVendor(id);
  const [jobs, invoices, payouts, people] = await Promise.all([
    ServiceRequestModel.countDocuments({ assigneeType: 'VENDOR', assigneeId: id }),
    VendorInvoiceModel.countDocuments({ vendorId: id }),
    VendorPayoutModel.countDocuments({ vendorId: id }),
    UserModel.countDocuments({ vendorId: id }),
  ]);
  const uses = [[jobs, 'job'], [invoices + payouts, 'payment record'], [people, 'login']]
    .filter(([n]) => n).map(([n, word]) => `${n} ${word}${n === 1 ? '' : 's'}`);
  if (uses.length) throw new ConflictError(`${vendor.companyName} has ${uses.join(', ')}, so it can't be deleted. Switch it off instead.`, 'VENDOR_IN_USE');
  await VendorModel.deleteOne({ _id: id });
  await audit('VENDOR_DELETED', id, user, { companyName: vendor.companyName });
}

export async function setBlacklistStatus(id: string, blacklisted: boolean, reason: string | undefined, user: AccessTokenPayload) {
  await findVendor(id);
  await VendorModel.updateOne({ _id: id }, blacklisted ? { $set: { blacklisted, blacklistReason: reason } } : { $set: { blacklisted }, $unset: { blacklistReason: 1 } });
  await audit(blacklisted ? 'VENDOR_BLACKLISTED' : 'VENDOR_BLACKLIST_REMOVED', id, user, { reason });
  return getVendor(id, user);
}

// ─── The vendor's team ──────────────────────────────────────────────────────

type TechnicianUser = Pick<IUser, 'name' | 'mobile' | 'email' | 'role' | 'status' | 'lastLoginAt'> & { _id: Types.ObjectId };

async function technicianViews(filter: Record<string, unknown>) {
  const rows = await VendorTechnicianModel.find(filter).select('+identity')
    .populate<{ userId: TechnicianUser | null }>('userId', 'name mobile email role status lastLoginAt')
    .populate<{ vendorId: { _id: Types.ObjectId; active: boolean } | null }>('vendorId', 'active').sort({ createdAt: 1 }).lean();
  const photos = await fileUrls(rows.map((t) => t.profilePhotoFileId));
  return rows.map(({ identity, ...t }) => ({
    ...t,
    identity: identityView(identity),
    drivingLicence: licenceView(identity?.drivingLicence),
    papers: papersOf({ identity, certificates: t.partnerProfile?.certificates, photoUrl: photos.get(String(t.profilePhotoFileId)) ?? null }),
    replacedPapers: replacedPapers(identity),
    vendorId: t.vendorId ? String(t.vendorId._id) : null,
    photoUrl: photos.get(String(t.profilePhotoFileId)) ?? null,
    vendorApp: vendorPersonStatus(t.userId, t.vendorId, t),
  }));
}

export const listVendorTechnicians = (vendorId: string) => technicianViews({ vendorId });

// Vendor-mobile's own-profile screen for VENDOR_TECHNICIAN — mirrors
// employees.service.ts's getOwnEmployee, since a vendor technician has no
// Employee record at all (they're a VendorTechnician instead).
export async function getOwnVendorTechnician(userId: string) {
  const technician = await VendorTechnicianModel.findOne({ userId })
    .populate('userId', 'name mobile email')
    .populate('vendorId', 'companyName');
  if (!technician) throw new NotFoundError('No vendor technician record linked to this account');
  return technician;
}

const belongsElsewhere = () => new ConflictError('This mobile number is already registered with another account. Contact CityCalls support.', 'MOBILE_IN_USE');

/** Links a technician login that exists: this vendor's, or one that belongs to nobody yet (office only). */
export async function createVendorTechnician(vendorId: string, input: { userId: string; skills: string[] }, actor: VendorActor) {
  await findVendor(vendorId);
  const user = await UserModel.findById(input.userId);
  const mine = user?.vendorId?.toString() === vendorId;
  if (!user || user.role !== 'VENDOR_TECHNICIAN' || !(mine || (!user.vendorId && actor.office))) {
    throw new ValidationError([{ field: 'userId', code: 'NOT_A_TECHNICIAN', message: 'Pick a technician login of this company, or add the technician with name and mobile number.' }]);
  }
  return joinTeam(vendorId, user, { skills: input.skills }, actor);
}

// Adds a technician to a vendor's team. A brand-new number gets a
// VENDOR_TECHNICIAN login (they sign in with OTP); an existing technician
// account with no vendor, or already this vendor's, is linked. Staff and
// other vendors' people are refused. A customer's number is only turned
// into a technician login by the office, never by another company.
export async function inviteVendorTechnician(vendorId: string, input: InviteTechnicianInput, actor: VendorActor) {
  const vendor = await findVendor(vendorId);
  if (vendor.blacklisted || vendor.active === false) throw new ConflictError('This vendor account is not active');
  const users = await findUsersByMobile(input.mobile);
  const user = users.find((u) => !CUSTOMER_ROLES.includes(u.role)) ?? users[0];
  if (!user || (actor.office && CUSTOMER_ROLES.includes(user.role))) {
    const login = await createPartnerLogin({ name: input.name, mobile: input.mobile, email: input.email, role: 'VENDOR_TECHNICIAN', vendorId, createdBy: actor.user.sub });
    try {
      return await joinTeam(vendorId, login.user, input, actor);
    } catch (error) {
      await login.undo();
      throw error;
    }
  }
  const sameVendor = user.vendorId?.toString() === vendorId;
  if (user.role !== 'VENDOR_TECHNICIAN' || (user.vendorId && !sameVendor)) throw belongsElsewhere();
  if (user.status !== 'ACTIVE') throw new ConflictError('This technician account is not active. Contact CityCalls support.', 'USER_INACTIVE');
  return joinTeam(vendorId, user, input, actor);
}

async function joinTeam(vendorId: string, user: IUser, input: Partial<Pick<InviteTechnicianInput, 'skills' | 'partnerProfile' | 'profilePhotoFileId' | 'identity'>>, actor: VendorActor) {
  const existing = await VendorTechnicianModel.findOne({ userId: user._id }).select('+identity').lean();
  if (existing && existing.vendorId.toString() !== vendorId) throw new ConflictError('This technician belongs to another vendor.', 'MOBILE_IN_USE');
  // Checked before the login is linked, so a refused form changes nothing.
  const { $set: set, ...moves } = await technicianChanges(vendorId, existing, { ...input, skills: input.skills?.length ? input.skills : undefined }, actor);
  if (!user.vendorId) await UserModel.updateOne({ _id: user._id, vendorId: { $exists: false } }, { $set: { vendorId: new Types.ObjectId(vendorId) } });
  await VendorTechnicianModel.updateOne({ userId: user._id }, { ...moves, $set: { ...set, vendorId, active: true } }, { upsert: true });
  const [view] = await technicianViews({ userId: user._id });
  await audit('VENDOR_TECHNICIAN_INVITED', vendorId, actor.user, { technicianId: String(view._id) });
  return view;
}

async function technicianChanges(vendorId: string, before: Pick<IVendorTechnician, 'skills' | 'partnerProfile' | 'profilePhotoFileId' | 'identity'> | null, input: UpdateTechnicianInput, actor: VendorActor) {
  const vendor = await findVendor(vendorId);
  if (input.profilePhotoFileId !== String(before?.profilePhotoFileId ?? '')) await assertPublicPhoto(input.profilePhotoFileId, 'VENDOR_TECHNICIAN_PHOTO');
  const saved = plainProfile(before?.partnerProfile);
  const profile = await profileFrom(input, saved, actor.office, vendor.partnerProfile?.businessCategories ?? []);
  const papers = input.identity ? identityChange(input.identity, before?.identity) : undefined;
  const { $set: paperSet, ...moves } = papers?.update() ?? { $set: {} };
  if (input.partnerProfile || papers) {
    const shown = Object.values(identityView(before?.identity)).concat(Object.values(licenceView(before?.identity?.drivingLicence) ?? {})).filter((v): v is string => typeof v === 'string' && Types.ObjectId.isValid(v));
    await claimPapers(input.partnerProfile ? profile : undefined, vendorId, actor.user, papers?.fileIds, [...certificatesOf(saved), ...shown]);
  }
  const $set: Record<string, unknown> = {
    ...paperSet,
    ...(input.active !== undefined ? { active: input.active } : {}),
    ...(input.profilePhotoFileId ? { profilePhotoFileId: input.profilePhotoFileId } : {}),
    ...(profile ? { partnerProfile: profile, skills: await legacySkills(profile, input.skills ?? before?.skills) } : {}),
  };
  return { ...moves, $set };
}

export async function updateVendorTechnician(vendorId: string, technicianId: string, input: UpdateTechnicianInput, actor: VendorActor) {
  // Both ids in one lookup: another company's technician is simply not there.
  const before = Types.ObjectId.isValid(technicianId) ? await VendorTechnicianModel.findOne({ _id: technicianId, vendorId }).select('+identity').lean() : null;
  if (!before) throw new NotFoundError('Technician not found');
  await VendorTechnicianModel.updateOne({ _id: technicianId, vendorId }, await technicianChanges(vendorId, before, input, actor), { runValidators: true });
  const switchedOff = input.active === false && before.active !== false;
  if (switchedOff) await endWorkSessions(String(before.userId));
  await audit('VENDOR_TECHNICIAN_UPDATED', vendorId, actor.user, { technicianId, fields: Object.keys(input), ...(input.active !== undefined ? { active: input.active } : {}) });
  const openJobs = switchedOff ? await ServiceRequestModel.countDocuments({ vendorTechnicianUserId: before.userId, status: { $in: OPEN_JOB_STATUSES } }) : 0;
  const [view] = await technicianViews({ _id: technicianId });
  return { technician: view, openJobs };
}

/** The office looked at a technician's paper. */
export async function reviewTechnicianPaper(vendorId: string, technicianId: string, review: PaperReview, user: AccessTokenPayload) {
  const [before] = Types.ObjectId.isValid(technicianId) ? await technicianViews({ _id: technicianId, vendorId }) : [];
  if (!before) throw new NotFoundError('Technician not found');
  if (before.papers.find((p) => p.item === review.item)?.status === 'NOT_ADDED') throw new ConflictError('Add this paper before checking it', 'KYC_VALUE_MISSING');
  await VendorTechnicianModel.updateOne({ _id: technicianId }, { $set: { [`identity.checks.${review.item}`]: { status: review.status, ...(review.note ? { note: review.note } : {}), by: new Types.ObjectId(user.sub), at: new Date() } } }, { runValidators: true });
  await audit('PARTNER_PAPER_REVIEWED', vendorId, user, { technicianId, ...review });
  const [view] = await technicianViews({ _id: technicianId });
  return view;
}

// ─── Performance ────────────────────────────────────────────────────────────

export interface VendorPerformance {
  vendorId: string;
  total: number;
  active: number;
  completed: number;
  declined: number;
  completedLast30: number;
  lastJobAt?: Date;
  /** Average customer rating (1–5) from job feedback, null until rated. */
  rating: number | null;
  ratingCount: number;
}

/** Job counts per vendor for the admin directory (office staff only), from the one place that counts them. */
export async function getVendorPerformance(user: AccessTokenPayload): Promise<VendorPerformance[]> {
  if (isVendorRole(user)) throw new ForbiddenError('Only office staff can compare vendors');
  const ids = (await VendorModel.find().distinct('_id')).map(String);
  const [all, last30] = await Promise.all([partnerNumbers('VENDOR', ids), partnerNumbers('VENDOR', ids, { from: new Date(Date.now() - 30 * 86_400_000) })]);
  return ids.map((vendorId) => {
    const n = all.get(vendorId)!;
    return {
      vendorId, total: n.assigned, active: n.openJobs, completed: n.completed, declined: n.rejected, completedLast30: last30.get(vendorId)!.completed,
      ...(n.lastJobAt ? { lastJobAt: n.lastJobAt } : {}), rating: n.rating, ratingCount: n.ratingCount,
    };
  }).filter((r) => r.total || r.active || r.completed);
}
