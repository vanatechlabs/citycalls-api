import { Types } from 'mongoose';
import { logActivity } from '../../lib/auditLog';
import { ForbiddenError, NotFoundError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { EmployeeModel } from '../employees/employees.model';
import { assertPublicPhoto, fileUrls } from '../files/files.service';
import { claimPrivateFiles, PRIVATE_FILES } from '../files/privateFiles';
import { VendorModel, VendorTechnicianModel } from '../vendors/vendors.model';
import { vendorPapers } from '../vendors/vendors.service';
import type { OwnPapersInput } from './partner.validation';
import { identityChange, identityView, PAPER_FILES, PartnerIdentity } from './partnerIdentity';
import { papersOf } from './partnerPapers';
import { buildPartnerProfile, certificateFileIds, legacySkills, plainProfile } from './partnerProfile.service';

// What a signed-in partner sees and adds of their own papers in the Vendor
// app: the owner for the company, a technician and an employee for themselves.

type PersonModel = typeof VendorTechnicianModel;
const STAFF = ['EMPLOYEE', 'TECHNICIAN'];

async function ownRecord(user: AccessTokenPayload) {
  if (user.role === 'VENDOR_OWNER') {
    const vendor = user.vendorId ? await VendorModel.findById(user.vendorId).select('+identity').lean() : null;
    if (vendor) return { type: 'VENDOR' as const, record: vendor, folder: { entityType: PRIVATE_FILES.vendor, entityId: String(vendor._id) } };
  } else if (user.role === 'VENDOR_TECHNICIAN') {
    const technician = user.vendorId ? await VendorTechnicianModel.findOne({ userId: user.sub, vendorId: user.vendorId }).select('+identity').lean() : null;
    if (technician) return { type: 'VENDOR_TECHNICIAN' as const, record: technician, folder: { entityType: PRIVATE_FILES.vendor, entityId: String(technician.vendorId) } };
  } else if (STAFF.includes(user.role)) {
    const employee = await EmployeeModel.findOne({ userId: user.sub }).select('+identity').lean();
    if (employee) return { type: 'EMPLOYEE' as const, record: employee, folder: { entityType: PRIVATE_FILES.employee, entityId: String(employee._id) } };
  } else {
    throw new ForbiddenError('Only the owner, a technician or an employee has papers here');
  }
  throw new NotFoundError('We could not find your profile. Please call the office.');
}

export async function getOwnPapers(user: AccessTokenPayload) {
  const { type, record } = await ownRecord(user);
  if (type === 'VENDOR') return { partnerType: type, ...vendorPapers(record) };
  const photoUrl = (await fileUrls([record.profilePhotoFileId])).get(String(record.profilePhotoFileId)) ?? null;
  return { partnerType: type, identity: identityView(record.identity), papers: papersOf({ identity: record.identity, certificates: record.partnerProfile?.certificates, photoUrl }) };
}

const idsOf = (identity?: PartnerIdentity) => PAPER_FILES
  .map(({ path }) => path.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], identity)).filter(Boolean).map(String);

/** Adds or replaces papers. Everything new waits for the office; what they accepted before stays until its paper changes. */
export async function saveOwnPapers(user: AccessTokenPayload, input: OwnPapersInput) {
  const { type, record, folder } = await ownRecord(user);
  const saved = plainProfile(record.partnerProfile);
  const vendor = type === 'VENDOR';
  const { photoFileId, gstFileId, bankFileId, ...identity } = input.identity ?? {};
  if (!vendor && (photoFileId || gstFileId || bankFileId)) throw new ForbiddenError('GST certificate and bank proof belong to the company');
  if (vendor && (input.profilePhotoFileId || identity.panNumber)) throw new ForbiddenError(identity.panNumber ? 'Change the PAN number in your company profile' : 'Send the photo of the owner as "photoFileId"');
  if (input.profilePhotoFileId) await assertPublicPhoto(input.profilePhotoFileId, type === 'EMPLOYEE' ? 'EMPLOYEE_PHOTO' : 'VENDOR_TECHNICIAN_PHOTO', user.sub);

  // New certificates join the saved ones; nothing here changes what the office checked.
  const profile = input.certificates?.length
    ? await buildPartnerProfile({ certificates: [...(saved?.certificates ?? []).map(asInput), ...input.certificates] }, saved, 'PARTNER') : undefined;
  if (profile) profile.confirmedAt = saved?.confirmedAt;
  const change = identityChange({ ...identity, ...(vendor ? { photoFileId, gstFileId, bankFileId } : {}) }, record.identity);
  const update = vendor ? change.update({ saved: record.kyc, path: 'kyc' }) : change.update();
  if (vendor && change.changed.includes('gst') && record.kyc?.gst) update.$set['kyc.gst'] = { status: 'PENDING', note: 'Changed after review', at: new Date() };

  await claimPrivateFiles([...change.fileIds, ...(profile ? certificateFileIds(profile) : [])], folder, user, [...idsOf(record.identity), ...(saved ? certificateFileIds(saved) : [])]);
  const $set = {
    ...update.$set,
    ...(input.profilePhotoFileId ? { profilePhotoFileId: new Types.ObjectId(input.profilePhotoFileId) } : {}),
    ...(profile ? { partnerProfile: profile, skills: await legacySkills(profile, record.skills) } : {}),
  };
  const model = (vendor ? VendorModel : type === 'EMPLOYEE' ? EmployeeModel : VendorTechnicianModel) as unknown as PersonModel;
  await model.updateOne({ _id: record._id }, { ...update, $set }, { runValidators: true });
  await logActivity({
    entityType: type, entityId: String(record._id), user, action: 'OWN_PAPERS_CHANGED', module: type === 'EMPLOYEE' ? 'employees' : 'vendors',
    newValue: { papers: change.changed, ...(input.certificates?.length ? { certificates: input.certificates.length } : {}), ...(input.profilePhotoFileId ? { photo: true } : {}) },
  });
  return getOwnPapers(user);
}

type SavedCertificate = NonNullable<ReturnType<typeof plainProfile>>['certificates'][number];
const asInput = (c: SavedCertificate) => ({
  _id: String(c._id), name: c.name, skillKey: c.skillKey, issuedAt: c.issuedAt, expiresAt: c.expiresAt, fileId: c.fileId ? String(c.fileId) : undefined,
});
