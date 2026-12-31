import crypto from 'crypto';
import { Types } from 'mongoose';
import { VendorSignupModel, VendorAppConfigModel, SignupDocument, VendorSignupFields } from './vendorApp.model';
import type { AddPapersInput, ApproveSignupInput, ListSignupsParams, SignupDocumentInput, SignupDocumentsInput, VendorSignupInput } from './signups.validation';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { EmployeeModel } from '../employees/employees.model';
import { createEmployee } from '../employees/employees.service';
import { FileModel } from '../files/files.model';
import { claimApplicantFiles, claimPrivateFiles, fileOfTicket, moveApplicationFiles, PRIVATE_FILES, publishPhoto } from '../files/privateFiles';
import { identityChange, IdentityInput, identityView, LicenceInput, licenceView, maskPan, openPan, PartnerIdentity, WHOLE_IDENTITY } from '../onboarding/partnerIdentity';
import { papersOf, replacedPapers } from '../onboarding/partnerPapers';
import { PartnerProfile } from '../onboarding/partnerProfile';
import { buildPartnerProfile, legacySkills, plainProfile, profileAfterOldEdit } from '../onboarding/partnerProfile.service';
import { notifyPartner, PartnerEvent } from '../partner-notifications/partnerNotifications';
import { CUSTOMER_ROLES, findUsersByMobile } from '../users/mobile';
import { createPartnerLogin, PartnerLogin } from '../users/partnerLogin';
import { VendorModel } from '../vendors/vendors.model';

// Applications to join: a vendor company or a direct CityCalls employee. One
// list, one review. Approving makes the login and the record together and
// copies what the applicant filled in, so nobody types it twice.

type Signup = VendorSignupFields & { _id: Types.ObjectId };

const uniq = <T>(values: T[]) => [...new Set(values)];
const isDuplicateKey = (error: unknown) => (error as { code?: number }).code === 11000;

// No 0/O or 1/I: people read this number out on the phone.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const newApplicationNo = () => `PA-${Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('')}`;

const typeOf = (signup: Pick<Signup, 'partnerType'>) => signup.partnerType ?? 'VENDOR';

function notify(event: PartnerEvent, signup: Pick<Signup, '_id' | 'mobile' | 'contactName' | 'applicationNo'>, more: { note?: string; userId?: string; attempt?: number } = {}) {
  return notifyPartner({ event, applicationId: String(signup._id), mobile: signup.mobile, name: signup.contactName, applicationNo: signup.applicationNo, ...more });
}

// ─── Applying ───────────────────────────────────────────────────────────────

const alreadySent = () => new ConflictError('We already have your request. Our team will call you soon.', 'SIGNUP_PENDING');

/** The form's profile, checked against the Skill Master. Undefined for a request of the older app. */
async function profileOf(input: VendorSignupInput): Promise<PartnerProfile | undefined> {
  if (!input.partnerProfile) return undefined;
  const { certificates, ...rest } = input.partnerProfile;
  return buildPartnerProfile({
    ...rest,
    // A stranger can't point at a stored file; their papers come as upload tickets.
    certificates: certificates?.map(({ skillKey, name, issuedAt, expiresAt }) => ({ skillKey, name, issuedAt, expiresAt })),
    preferredPincodes: rest.preferredPincodes?.length ? rest.preferredPincodes : input.pinCodes,
    experienceYears: rest.experienceYears ?? input.experienceYears,
  }, undefined, 'PARTNER');
}

const toDocuments = (input: Pick<SignupDocumentInput, 'kind' | 'side' | 'name'>[], fileIds: Types.ObjectId[]): SignupDocument[] =>
  input.map((d, i) => ({ kind: d.kind, ...(d.side ? { side: d.side } : {}), ...(d.name ? { name: d.name } : {}), fileId: fileIds[i], at: new Date() }));

/** A certificate paper named like a certificate of the profile belongs to it. */
function attachCertificates(profile: PartnerProfile | undefined, documents: SignupDocument[]): void {
  for (const certificate of profile?.certificates ?? []) {
    if (certificate.fileId) continue;
    const paper = documents.find((d) => d.kind === 'CERTIFICATE' && d.name?.toLowerCase() === certificate.name.toLowerCase());
    if (paper) certificate.fileId = paper.fileId;
  }
}

export async function createVendorSignup(input: VendorSignupInput) {
  const config = await VendorAppConfigModel.findOne({ key: 'default' }).select('signupsOpen').lean();
  if (config && config.signupsOpen === false) throw new ConflictError('Partner sign-ups are closed right now. Please call CityCalls.', 'SIGNUPS_CLOSED');
  // Bots fill every field; pretend success so they learn nothing.
  if (input.website) return { received: true, applicationNo: newApplicationNo() };
  // A customer may apply: their login becomes a partner login on approval and keeps the bookings.
  if ((await findUsersByMobile(input.mobile)).some((u) => !CUSTOMER_ROLES.includes(u.role))) {
    throw new ConflictError('This number already has a CityCalls login. Sign in with OTP instead.', 'MOBILE_IN_USE');
  }
  if (await VendorSignupModel.exists({ mobile: input.mobile, status: 'PENDING' })) throw alreadySent();

  const employee = input.partnerType === 'EMPLOYEE';
  const profile = await profileOf(input);
  const uploads = input.documents ?? [];
  const documents = toDocuments(uploads, uploads.map((d) => fileOfTicket(d.uploadId)));
  attachCertificates(profile, documents);
  const identity = identityChange(
    { panNumber: input.pan, aadhaarLast4: input.aadhaarLast4, ...picturesOf(documents, employee, input.drivingLicence) }, undefined, { errorsAt: '' },
  ).fields;
  const signup = {
    ...(input.partnerType ? { partnerType: input.partnerType } : {}),
    ...(employee ? {} : { companyName: input.companyName, teamSize: input.teamSize, gst: input.gst }),
    contactName: input.contactName, mobile: input.mobile, email: input.email, city: input.city, note: input.note,
    exactAddress: input.exactAddress, pincode: input.pincode, district: input.district, state: input.state,
    pinCodes: uniq([...input.pinCodes, ...(profile?.preferredPincodes ?? [])]),
    skills: profile ? await legacySkills(profile, input.skills) : uniq(input.skills),
    partnerProfile: profile,
    ...(documents.length ? { documents } : {}),
    ...(Object.keys(identity).length ? { identity } : {}),
  };
  const _id = new Types.ObjectId();
  const applicationNo = await saveNew(_id, signup);
  try {
    await claimApplicantFiles(uploads.map((d) => d.uploadId), _id);
  } catch (error) {
    // So they can send it again with the document uploaded anew.
    await VendorSignupModel.deleteOne({ _id });
    throw error;
  }
  await notify('PARTNER_APPLICATION_SUBMITTED', { _id, mobile: input.mobile, contactName: input.contactName, applicationNo });
  return { received: true, applicationNo };
}

/**
 * The papers sent together, as fields of the identity. Of two-sided papers the
 * first picture is the front and a second one the back unless they say so; a
 * new front without a back takes the old back away, which belongs to the old card.
 */
function picturesOf(documents: SignupDocument[], employee: boolean, licence?: LicenceInput | null): IdentityInput {
  const last = (kind: SignupDocument['kind']) => documents.filter((d) => d.kind === kind).at(-1)?.fileId.toString();
  const sides = (kind: SignupDocument['kind']) => {
    const all = documents.filter((d) => d.kind === kind);
    const open = all.filter((d) => !d.side);
    const front = all.find((d) => d.side === 'FRONT') ?? open.shift();
    const back = all.find((d) => d.side === 'BACK') ?? open.shift();
    return { front: front?.fileId.toString(), back: back ? back.fileId.toString() : front ? null : undefined };
  };
  const [aadhaar, driving] = [sides('AADHAAR'), sides('DRIVING_LICENCE')];
  return {
    panFileId: last('PAN'),
    aadhaarFileId: aadhaar.front,
    aadhaarBackFileId: aadhaar.back,
    ...(licence || driving.front || driving.back ? { drivingLicence: { number: licence?.number, expiresAt: licence?.expiresAt, fileId: driving.front, backFileId: driving.back } } : {}),
    // An employee's photo becomes their public portrait on approval; GST and bank proof are for companies.
    ...(employee ? {} : { photoFileId: last('PHOTO'), gstFileId: last('GST'), bankFileId: last('BANK') }),
  };
}

async function saveNew(_id: Types.ObjectId, signup: Record<string, unknown>): Promise<string> {
  for (let tries = 0; ; tries += 1) {
    const applicationNo = newApplicationNo();
    try {
      await VendorSignupModel.create({ _id, ...signup, applicationNo });
      return applicationNo;
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      const sameNumber = 'applicationNo' in ((error as { keyPattern?: object }).keyPattern ?? {});
      if (!sameNumber || tries >= 3) throw alreadySent();
    }
  }
}

/** Number and mobile must belong together; anything else is "not found". */
async function ownApplication(applicationNo: string, mobile: string) {
  const signup = await VendorSignupModel.findOne({ applicationNo: applicationNo.trim().toUpperCase(), mobile }).lean();
  if (!signup) throw new NotFoundError('We could not find this application. Check the application number and the mobile number.');
  return signup;
}

function publicStatus(signup: Pick<Signup, 'status' | 'reviewNote' | 'documentsRequest'>) {
  const asked = signup.status === 'PENDING' && signup.documentsRequest && !signup.documentsRequest.receivedAt ? signup.documentsRequest : undefined;
  const note = asked ? asked.note : signup.status === 'REJECTED' ? signup.reviewNote : undefined;
  return { status: signup.status, ...(note ? { note } : {}), ...(asked ? { documentsNeeded: asked.documents } : {}) };
}

export async function getSignupStatus(applicationNo: string, mobile: string) {
  return publicStatus(await ownApplication(applicationNo, mobile));
}

/** Adds papers to an open application, whoever sends them. */
async function addPapers(signup: Signup, documents: SignupDocument[], licence: LicenceInput | null | undefined, set: Record<string, unknown> = {}) {
  const profile = plainProfile(signup.partnerProfile);
  attachCertificates(profile, documents);
  const change = identityChange(picturesOf(documents, typeOf(signup) === 'EMPLOYEE', licence), signup.identity, { errorsAt: '' }).update();
  return async () => {
    const updated = await VendorSignupModel.findOneAndUpdate(
      { _id: signup._id, status: 'PENDING' },
      {
        ...change,
        $push: { documents: { $each: documents }, ...change.$push },
        $set: { ...set, ...(profile ? { 'partnerProfile.certificates': profile.certificates } : {}), ...change.$set },
      },
      { new: true },
    ).lean();
    if (!updated) throw reviewed();
    return updated;
  };
}

/** The applicant sends the papers the office asked for. */
export async function addSignupDocuments(applicationNo: string, mobile: string, input: SignupDocumentsInput) {
  const signup = await findSignup(String((await ownApplication(applicationNo, mobile))._id));
  if (signup.status !== 'PENDING') throw new ConflictError('This application was already reviewed.', 'SIGNUP_REVIEWED');
  if (!signup.documentsRequest || signup.documentsRequest.receivedAt) throw new ConflictError('We are not waiting for any document right now.', 'NO_DOCUMENTS_ASKED');
  const tickets = input.documents.map((d) => d.uploadId);
  // Checked before the uploads are used up, so a wrong date can be corrected and sent again.
  const save = await addPapers(signup, toDocuments(input.documents, tickets.map(fileOfTicket)), input.drivingLicence, { 'documentsRequest.receivedAt': new Date() });
  await claimApplicantFiles(tickets, signup._id);
  return publicStatus(await save());
}

/** A paper the applicant handed over at the office. */
export async function addPapersByOffice(id: string, input: AddPapersInput, actor: AccessTokenPayload) {
  const signup = await findSignup(id);
  if (signup.status !== 'PENDING') throw reviewed();
  const save = await addPapers(signup, toDocuments(input.documents, input.documents.map((d) => new Types.ObjectId(d.fileId))), input.drivingLicence);
  await claimPrivateFiles(input.documents.map((d) => d.fileId), { entityType: PRIVATE_FILES.application, entityId: id }, actor);
  await save();
  await logActivity({ entityType: 'VENDOR_SIGNUP', entityId: id, user: actor, action: 'VENDOR_SIGNUP_DOCUMENTS_ADDED', module: 'vendors', newValue: { applicationNo: signup.applicationNo, kinds: uniq(input.documents.map((d) => d.kind)) } });
  return getVendorSignup(id);
}

// ─── The office's list ──────────────────────────────────────────────────────

/** NONE: nothing asked. ASKED: waiting for the applicant. RECEIVED: they answered, please look again. */
const documentsState = (signup: Pick<Signup, 'documentsRequest'>) =>
  (!signup.documentsRequest ? 'NONE' : signup.documentsRequest.receivedAt ? 'RECEIVED' : 'ASKED');

export async function listVendorSignups(params: ListSignupsParams) {
  const filter: Record<string, unknown> = {};
  if (params.status) filter.status = params.status;
  // Requests from before both kinds existed have no type: they are vendors.
  if (params.partnerType) filter.partnerType = params.partnerType === 'EMPLOYEE' ? 'EMPLOYEE' : { $ne: 'EMPLOYEE' };
  if (params.q) {
    const text = { $regex: params.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    filter.$or = ['companyName', 'contactName', 'mobile', 'city', 'applicationNo', 'email'].map((field) => ({ [field]: text }));
  }
  const skip = (params.page - 1) * params.limit;
  const [items, total, pending, pendingEmployees] = await Promise.all([
    VendorSignupModel.find(filter).select('+identity -exactAddress').sort({ status: 1, createdAt: -1 }).skip(skip).limit(params.limit).populate('reviewedBy', 'name').lean(),
    VendorSignupModel.countDocuments(filter),
    VendorSignupModel.countDocuments({ status: 'PENDING' }),
    VendorSignupModel.countDocuments({ status: 'PENDING', partnerType: 'EMPLOYEE' }),
  ]);
  return {
    items: items.map(({ identity, documents, ...s }) => ({
      ...s, partnerType: typeOf(s), pan: identity?.panMasked ?? maskPan(s.pan),
      drivingLicence: licenceView(identity?.drivingLicence),
      documentsCount: documents?.length ?? 0, documentsState: documentsState(s),
    })),
    meta: { ...buildPaginationMeta(params.page, params.limit, total), pending, pendingVendors: pending - pendingEmployees, pendingEmployees },
  };
}

async function findSignup(id: string): Promise<Signup> {
  const signup = Types.ObjectId.isValid(id) ? await VendorSignupModel.findById(id).select(WHOLE_IDENTITY).lean() : null;
  if (!signup) throw new NotFoundError('Request not found');
  return signup as unknown as Signup;
}

/** Everything the reviewer needs. ID numbers are masked; the papers open through /files/:id/content, which logs who looked. */
export async function getVendorSignup(id: string) {
  const { identity, documents = [], pan, ...signup } = await findSignup(id);
  await VendorSignupModel.populate(signup, { path: 'reviewedBy', select: 'name' });
  const [files, logins] = await Promise.all([
    FileModel.find({ _id: { $in: documents.map((d) => d.fileId) }, deletedAt: { $exists: false } }).select('mimeType sizeBytes').lean(),
    signup.status === 'PENDING' ? findUsersByMobile(signup.mobile) : Promise.resolve([]),
  ]);
  const fileOf = new Map(files.map((f) => [String(f._id), f]));
  const staff = logins.find((u) => !CUSTOMER_ROLES.includes(u.role));
  const login = staff ?? logins[0];
  return {
    ...signup,
    partnerType: typeOf(signup),
    pan: identity?.panMasked ?? maskPan(pan),
    identity: { ...identityView(identity), panMasked: identity?.panMasked ?? maskPan(pan) },
    papers: papersOf({
      identity: { ...identity, panMasked: identity?.panMasked ?? maskPan(pan), photoFileId: documents.filter((d) => d.kind === 'PHOTO').at(-1)?.fileId },
      certificates: signup.partnerProfile?.certificates,
      ...(typeOf(signup) === 'EMPLOYEE' ? {} : { vendor: { panMasked: identity?.panMasked ?? maskPan(pan), gst: signup.gst ?? '', account: '', showBank: true } }),
    }),
    replacedPapers: replacedPapers(identity),
    documents: documents.map((d) => ({ ...d, mimeType: fileOf.get(String(d.fileId))?.mimeType ?? null, sizeBytes: fileOf.get(String(d.fileId))?.sizeBytes ?? null, available: fileOf.has(String(d.fileId)) })),
    documentsState: documentsState(signup),
    /** Who has this number today. A customer is upgraded; a staff or vendor login has to be sorted out first. */
    existingLogin: login ? { name: login.name, role: login.role, blocksApproval: !!staff } : null,
  };
}

// ─── Review ─────────────────────────────────────────────────────────────────

const reviewed = () => new ConflictError('This request was already reviewed', 'SIGNUP_REVIEWED');

/** Only one of two people clicking at the same time gets the request. */
async function claim(signup: Signup, set: Record<string, unknown>): Promise<Signup> {
  const claimed = await VendorSignupModel.findOneAndUpdate(
    { _id: signup._id, status: 'PENDING' },
    // Older requests have no number yet; messages and the status check need one.
    { $set: { ...set, ...(signup.applicationNo ? {} : { applicationNo: newApplicationNo() }) } },
    { new: true },
  ).lean();
  if (!claimed) throw reviewed();
  return claimed as unknown as Signup;
}

export async function rejectVendorSignup(id: string, note: string, actor: AccessTokenPayload) {
  const signup = await claim(await findSignup(id), { status: 'REJECTED', reviewNote: note, reviewedBy: new Types.ObjectId(actor.sub), reviewedAt: new Date() });
  await logActivity({ entityType: 'VENDOR_SIGNUP', entityId: id, user: actor, action: 'VENDOR_SIGNUP_REJECTED', module: 'vendors', newValue: { applicationNo: signup.applicationNo, note } });
  await notify('PARTNER_APPLICATION_REJECTED', signup, { note });
  return withoutIds(signup);
}

export async function requestSignupDocuments(id: string, input: { note: string; documents: string[] }, actor: AccessTokenPayload) {
  const before = await findSignup(id);
  if (before.status !== 'PENDING') throw reviewed();
  const count = (before.documentsRequest?.count ?? 0) + 1;
  const signup = await claim(before, {
    documentsRequest: { note: input.note, documents: uniq(input.documents), at: new Date(), by: new Types.ObjectId(actor.sub), count },
  });
  await logActivity({ entityType: 'VENDOR_SIGNUP', entityId: id, user: actor, action: 'VENDOR_SIGNUP_DOCUMENTS_REQUESTED', module: 'vendors', newValue: { applicationNo: signup.applicationNo, documents: input.documents } });
  await notify('PARTNER_DOCUMENTS_REQUIRED', signup, { note: [uniq(input.documents).join(', '), input.note].filter(Boolean).join('. '), attempt: count });
  return withoutIds(signup);
}

/** The answer of a review click: never the ID details. */
function withoutIds({ identity: _identity, pan, ...signup }: Signup) {
  void _identity;
  return { ...signup, partnerType: typeOf(signup), ...(pan ? { pan: maskPan(pan) } : {}) };
}

/** What the applicant filled in, or for an older request what its skills and pincodes say (then nobody confirmed it yet). */
const profileFor = async (signup: Signup): Promise<PartnerProfile> =>
  plainProfile(signup.partnerProfile) ?? profileAfterOldEdit(undefined, { skills: signup.skills, pinCodes: signup.pinCodes });

/** `mayAddEmployees`: the reviewer also holds the right to create employees. */
export async function approveVendorSignup(id: string, input: ApproveSignupInput, actor: AccessTokenPayload, mayAddEmployees = true) {
  const signup = await findSignup(id);
  if (signup.status !== 'PENDING') throw reviewed();
  const employee = typeOf(signup) === 'EMPLOYEE';
  if (employee && !mayAddEmployees) throw new ForbiddenError('You need the right to add employees to approve this one');
  if (employee && !input.branchId) throw new ValidationError([{ field: 'branchId', code: 'REQUIRED_FIELD_MISSING', message: 'Pick the branch this employee will work in' }]);

  // Claim first, so a double click can't create two of them.
  const claimed = await claim(signup, { status: 'APPROVED', reviewedBy: new Types.ObjectId(actor.sub), reviewedAt: new Date(), ...(input.note ? { reviewNote: input.note } : {}) });
  try {
    const made = employee ? await makeEmployee(claimed, signup.identity, input, actor) : await makeVendor(claimed, signup, input, actor);
    await notify('PARTNER_APPLICATION_APPROVED', claimed, { userId: made.userId });
    if (made.vendorId) await notifyPartner({ event: 'PARTNER_ACCOUNT_ACTIVATED', applicationId: made.vendorId, mobile: signup.mobile, name: signup.contactName, userId: made.userId });
    return { signup: { ...withoutIds(claimed), vendorId: made.vendorId, employeeId: made.employeeId }, vendorId: made.vendorId, employeeId: made.employeeId };
  } catch (error) {
    // Undo so the request can be approved again once the problem is fixed.
    await VendorSignupModel.updateOne({ _id: id }, { $set: { status: 'PENDING' }, $unset: { reviewedBy: 1, reviewedAt: 1, reviewNote: 1 } });
    throw error;
  }
}

interface Made { userId: string; vendorId?: string; employeeId?: string }

const papersBack = (signup: Signup) => FileModel.updateMany(
  { _id: { $in: (signup.documents ?? []).map((d) => d.fileId) } },
  { $set: { entityType: PRIVATE_FILES.application, entityId: signup._id } },
);

async function makeVendor(signup: Signup, sealed: Signup, input: ApproveSignupInput, actor: AccessTokenPayload): Promise<Made> {
  const vendorId = new Types.ObjectId();
  const pan = openPan(sealed.identity) ?? sealed.pan;
  // A company keeps its PAN in its own field, which KYC Review compares.
  const { panMasked: _masked, panSealed: _sealed, ...identity } = sealed.identity ?? {};
  void _masked; void _sealed;
  let login: PartnerLogin | undefined;
  try {
    const profile = await profileFor(signup);
    await VendorModel.create({
      _id: vendorId,
      companyName: signup.companyName ?? signup.contactName,
      contactPersons: [{ name: signup.contactName, mobile: signup.mobile, role: 'Owner', ...(signup.email ? { email: signup.email } : {}) }],
      serviceAreas: { pinCodes: signup.pinCodes },
      skills: signup.skills,
      partnerProfile: profile,
      ...(signup.gst ? { gst: signup.gst } : {}),
      ...(pan ? { pan } : {}),
      ...(Object.keys(identity).length ? { identity } : {}),
      commissionModel: 'FIXED',
      commissionRate: input.commissionRate ?? 0,
      active: true,
      signupId: signup._id,
    });
    login = await createPartnerLogin({ name: signup.contactName, mobile: signup.mobile, email: signup.email, role: 'VENDOR_OWNER', vendorId: vendorId.toString(), createdBy: actor.sub });
    await moveApplicationFiles(signup._id, { entityType: PRIVATE_FILES.vendor, entityId: vendorId });
    await VendorSignupModel.updateOne({ _id: signup._id }, { $set: { vendorId } });
    return { userId: login.user.id, vendorId: vendorId.toString() };
  } catch (error) {
    await VendorModel.deleteOne({ _id: vendorId });
    await login?.undo();
    await papersBack(signup);
    throw error;
  }
}

async function makeEmployee(signup: Signup, identity: PartnerIdentity | undefined, input: ApproveSignupInput, actor: AccessTokenPayload): Promise<Made> {
  const profile = await profileFor(signup);
  const employee = await createEmployee({
    name: signup.contactName, mobile: signup.mobile, email: signup.email, role: input.role,
    branchId: input.branchId!, subBranchId: input.subBranchId, teamId: input.teamId, dailyCapacity: input.dailyCapacity,
    exactAddress: signup.exactAddress, pincode: signup.pincode, city: signup.city, state: signup.state, skills: signup.skills,
  }, actor, { profile, identity, applicationId: signup._id });
  const employeeId = String(employee._id);
  await VendorSignupModel.updateOne({ _id: signup._id }, { $set: { employeeId } });
  // The photo they sent is private; customers see a copy made for that. The office can add one later, so this never blocks an approval.
  const photo = signup.documents?.filter((d) => d.kind === 'PHOTO').at(-1);
  if (photo) {
    await publishPhoto(photo.fileId, { entityType: 'EMPLOYEE_PHOTO', entityId: employeeId })
      .then((fileId) => fileId && EmployeeModel.updateOne({ _id: employeeId }, { $set: { profilePhotoFileId: fileId } }))
      .catch((error) => console.error('[sign-ups] the photo could not be copied', error));
  }
  return { userId: String(employee.userId!._id), employeeId };
}
