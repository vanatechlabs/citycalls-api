import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Types } from 'mongoose';
import { env } from '../../config/env';
import { logActivity } from '../../lib/auditLog';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { getDataScope } from '../../lib/permissionCache';
import { menuGrantScope } from '../../lib/menuGrants';
import { assertFileAllowed, deleteLocalFile, documentTypeOf, localFilePath, saveLocalFile } from '../../lib/fileStorage';
import { EmployeeModel } from '../employees/employees.model';
import { PAPER_FILES } from '../onboarding/partnerIdentity';
import { VendorModel, VendorTechnicianModel } from '../vendors/vendors.model';
import { FileCategory, FileModel, IFile } from './files.model';

// ID proofs, certificates and other papers of partners. The public GET /files
// endpoints never show them. They are read through GET /files/:id/content by
// the people below, and every read is written to the audit log.
export const PRIVATE_FILES = {
  /** Papers of a vendor company and its technicians. */
  vendor: 'VENDOR_KYC',
  employee: 'EMPLOYEE_KYC',
  /** Sent with an application that isn't approved yet. */
  application: 'PARTNER_APPLICATION',
  /** Uploaded in a form whose record isn't saved yet. */
  draft: 'PARTNER_DRAFT',
  /** Bank slip of a vendor payout: only payouts/paymentProof.ts adds and shows it. */
  payout: 'VENDOR_PAYOUT',
} as const;
export const PRIVATE_ENTITY_TYPES: string[] = Object.values(PRIVATE_FILES);
export const isPrivateEntity = (entityType: string): boolean => PRIVATE_ENTITY_TYPES.includes(entityType);

const VENDOR_EDITORS = ['VENDOR_OWNER', 'VENDOR_MANAGER'];
/** Signed in to the Vendor app: they may add papers of their own. */
const PARTNERS = [...VENDOR_EDITORS, 'VENDOR_TECHNICIAN', 'EMPLOYEE', 'TECHNICIAN'];
const NOT_OFFICE = ['CUSTOMER', 'BUSINESS_CUSTOMER', 'EMPLOYEE', 'TECHNICIAN', 'VENDOR_TECHNICIAN', 'OUTSOURCED_PARTNER'];

export interface Reader { user: AccessTokenPayload; menuAccess?: string[] }

const scopeOf = ({ user, menuAccess }: Reader, module: string, action: string) =>
  getDataScope(user.role, module, action) ?? menuGrantScope(menuAccess, module, action);

/** Who may add a private document, and to whose folder. */
export function assertMayAttach(entityType: string, entityId: string, user: AccessTokenPayload): void {
  if (!isPrivateEntity(entityType)) return;
  // Part of a money record, so nobody adds or removes it from outside the payout.
  if (entityType === PRIVATE_FILES.payout) throw new ForbiddenError('Open the payout to add or see its payment proof');
  // A draft belongs to the person who uploads it until a form names it.
  if (entityType === PRIVATE_FILES.draft && PARTNERS.includes(user.role)) return;
  if (VENDOR_EDITORS.includes(user.role)) {
    if (entityType === PRIVATE_FILES.vendor && user.vendorId && user.vendorId === entityId) return;
    throw new ForbiddenError('You can only upload documents for your own company');
  }
  if (NOT_OFFICE.includes(user.role)) throw new ForbiddenError('Only the office can upload these documents');
}

/** Papers stay in the history. Only an upload nobody used yet can be taken back, by the one who made it. */
export function assertMayRemove(file: Pick<IFile, 'entityType' | 'uploadedBy'>, user: AccessTokenPayload): void {
  if (!isPrivateEntity(file.entityType)) return;
  if (file.entityType !== PRIVATE_FILES.draft || String(file.uploadedBy ?? '') !== user.sub) {
    throw new ForbiddenError('Saved documents can\'t be deleted. Add a new one instead; the old one stays in the history.');
  }
}

const namedIn = (id: unknown) => ({ $or: [...PAPER_FILES.map(({ path: field }) => ({ [`identity.${field}`]: id })), { 'partnerProfile.certificates.fileId': id }] });

/** Papers of a company: the owner sees all, the manager those of the team, a technician only their own. */
async function mayReadInCompany(file: IFile, user: AccessTokenPayload): Promise<boolean> {
  const vendorId = String(file.entityId);
  if (user.vendorId !== vendorId) return false;
  if (user.role === 'VENDOR_OWNER') return true;
  if (user.role === 'VENDOR_TECHNICIAN') return !!(await VendorTechnicianModel.exists({ vendorId, userId: user.sub, ...namedIn(file._id) }));
  if (user.role !== 'VENDOR_MANAGER') return false;
  return String(file.uploadedBy ?? '') === user.sub
    || !!(await VendorTechnicianModel.exists({ vendorId, ...namedIn(file._id) }))
    || !!(await VendorModel.exists({ _id: vendorId, 'partnerProfile.certificates.fileId': file._id }));
}

async function mayRead(file: IFile, reader: Reader): Promise<boolean> {
  const { user } = reader;
  const owner = String(file.entityId);
  switch (file.entityType) {
    case PRIVATE_FILES.vendor:
      if (user.vendorId || NOT_OFFICE.includes(user.role)) return mayReadInCompany(file, user);
      return scopeOf(reader, 'vendors', 'edit') === 'ALL';
    case PRIVATE_FILES.application:
      return !user.vendorId && scopeOf(reader, 'vendors', 'create') === 'ALL';
    case PRIVATE_FILES.draft:
      return String(file.uploadedBy ?? '') === user.sub;
    case PRIVATE_FILES.employee: {
      const employee = await EmployeeModel.findById(owner).select('userId branchId subBranchId').lean();
      if (!employee) return user.role === 'SUPER_ADMIN';
      if (String(employee.userId) === user.sub) return true;
      const scope = scopeOf(reader, 'employees', 'edit');
      if (scope === 'ALL') return true;
      if (scope === 'BRANCH') return !!user.branchId && String(employee.branchId) === user.branchId;
      return scope === 'SUB_BRANCH' && !!user.subBranchId && String(employee.subBranchId ?? '') === user.subBranchId;
    }
    default:
      return false;
  }
}

/** The document itself, for someone who may see it. Each read is logged. */
export async function readPrivateFile(id: string, reader: Reader): Promise<{ mimeType: string; name: string; body: Buffer }> {
  const file = Types.ObjectId.isValid(id) ? await FileModel.findById(id) : null;
  // The same answer for "not there" and "not for you", so ids can't be probed.
  if (!file || file.deletedAt || !isPrivateEntity(file.entityType) || !(await mayRead(file, reader))) throw new NotFoundError('File not found');
  const body = file.provider === 'LOCAL' ? readLocal(file.key) : await readCloudinary(file.url);
  await logActivity({
    entityType: file.entityType, entityId: String(file.entityId), user: reader.user, action: 'PRIVATE_DOCUMENT_VIEWED', module: 'files',
    newValue: { fileId: file.id, category: file.category },
  });
  return { mimeType: file.mimeType, name: `document-${file.id}${path.extname(file.key) || ''}`, body };
}

function readLocal(key: string): Buffer {
  const absolutePath = localFilePath(key);
  if (!absolutePath) throw new NotFoundError('This document is no longer on the server. Please upload it again.');
  return fs.readFileSync(absolutePath);
}

// Papers uploaded before private storage existed can still be on Cloudinary.
// The address comes from the browser that uploaded them, so nothing else is fetched.
async function readCloudinary(url: string): Promise<Buffer> {
  if (!/^https:\/\/res\.cloudinary\.com\//.test(url)) throw new NotFoundError('File not found');
  const unavailable = () => new AppError(503, 'The document store did not answer. Please try again.', [{ field: 'file', code: 'FILE_UNAVAILABLE', message: 'The document store did not answer. Please try again.' }]);
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'error' }).catch(() => { throw unavailable(); });
  if (!response.ok) throw unavailable();
  return Buffer.from(await response.arrayBuffer());
}

// ─── Documents of an applicant who isn't signed in ──────────────────────────

const signature = (fileId: string) => crypto.createHmac('sha256', env.secretsEncryptionKey).update(`partner-upload:${fileId}`).digest('hex').slice(0, 32);

/** Saves one document and returns the ticket that proves this sender uploaded it. */
export async function saveApplicantFile(input: { originalName: string; buffer: Buffer }): Promise<{ uploadId: string }> {
  const mimeType = documentTypeOf(input.buffer);
  if (!mimeType) throw new ValidationError([{ field: 'file', code: 'FILE_TYPE_NOT_ALLOWED', message: 'Send a photo (JPG or PNG) or a PDF.' }]);
  assertFileAllowed('VENDOR_DOCUMENT', mimeType, input.buffer.length);
  const folder = new Types.ObjectId();
  const extension = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' }[mimeType];
  const saved = saveLocalFile(PRIVATE_FILES.draft, folder.toString(), 'VENDOR_DOCUMENT', `document${extension}`, input.buffer, true);
  const file = await FileModel.create({ category: 'VENDOR_DOCUMENT', entityType: PRIVATE_FILES.draft, entityId: folder, provider: 'LOCAL', key: saved.key, url: saved.url, mimeType, sizeBytes: input.buffer.length });
  return { uploadId: `${file.id}.${signature(file.id)}` };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Papers uploaded on a form that was never sent. A few at a time, whenever someone uploads. */
export async function clearOldApplicantFiles(limit = 20): Promise<number> {
  const old = await FileModel.find({ entityType: PRIVATE_FILES.draft, uploadedBy: { $exists: false }, provider: 'LOCAL', createdAt: { $lt: new Date(Date.now() - DAY_MS) } }).sort({ _id: 1 }).limit(limit).lean();
  for (const file of old) {
    // Only while it is still unclaimed: its application may be arriving right now.
    const gone = await FileModel.deleteOne({ _id: file._id, entityType: PRIVATE_FILES.draft });
    if (gone.deletedCount) deleteLocalFile(file.key);
  }
  return old.length;
}

/** Checks the tickets and moves the documents into the application's folder. */
export async function claimApplicantFiles(uploadIds: string[], applicationId: Types.ObjectId): Promise<Types.ObjectId[]> {
  const ids = uploadIds.map((uploadId) => {
    const [id, proof] = uploadId.split('.');
    const expected = Types.ObjectId.isValid(id) ? signature(id) : '';
    const valid = !!proof && proof.length === expected.length && crypto.timingSafeEqual(Buffer.from(proof), Buffer.from(expected));
    if (!valid) throw expired();
    return new Types.ObjectId(id);
  });
  if (!ids.length) return [];
  const moved = await FileModel.updateMany(
    { _id: { $in: ids }, entityType: PRIVATE_FILES.draft, uploadedBy: { $exists: false }, deletedAt: { $exists: false } },
    { $set: { entityType: PRIVATE_FILES.application, entityId: applicationId } },
  );
  if (moved.modifiedCount !== new Set(ids.map(String)).size) throw expired();
  return ids;
}

/** The file a ticket stands for. Whether it really is theirs is checked when it is claimed. */
export const fileOfTicket = (uploadId: string) => new Types.ObjectId(uploadId.split('.')[0]);

const expired = () => new ValidationError([{ field: 'documents', code: 'UPLOAD_NOT_FOUND', message: 'One of the documents did not reach us. Please upload it again.' }]);

// ─── Documents of a form filled in by someone who is signed in ──────────────

/**
 * Checks that every file a form names may be used for this owner, and moves
 * the ones uploaded before the record existed into its folder. With `own`
 * (someone changing their own papers) only these saved files and their own
 * uploads will do, not every paper in the company's folder.
 */
export async function claimPrivateFiles(fileIds: (string | undefined)[], owner: { entityType: string; entityId: string }, user: AccessTokenPayload, own?: string[]): Promise<void> {
  const ids = [...new Set(fileIds.filter((id): id is string => !!id))];
  if (!ids.length) return;
  const files = await FileModel.find({ _id: { $in: ids }, deletedAt: { $exists: false } }).select('entityType entityId uploadedBy').lean();
  const mine = (f: (typeof files)[number]) =>
    (f.entityType === owner.entityType && String(f.entityId) === owner.entityId && (!own || own.includes(String(f._id)) || String(f.uploadedBy ?? '') === user.sub))
    || (f.entityType === PRIVATE_FILES.draft && String(f.uploadedBy ?? '') === user.sub);
  if (files.length !== ids.length || !files.every(mine)) {
    throw new ValidationError([{ field: 'fileId', code: 'FILE_NOT_YOURS', message: 'One of the documents could not be used. Please upload it again.' }]);
  }
  await FileModel.updateMany({ _id: { $in: ids }, entityType: PRIVATE_FILES.draft }, { $set: owner });
}

/** An application was approved: its papers now belong to the vendor or employee. */
export async function moveApplicationFiles(applicationId: unknown, to: { entityType: string; entityId: unknown }): Promise<void> {
  await FileModel.updateMany({ entityType: PRIVATE_FILES.application, entityId: applicationId }, { $set: to });
}

/** A copy of a private photo that may be shown to customers, e.g. the technician's portrait. */
export async function publishPhoto(fileId: unknown, owner: { entityType: string; entityId: string }, category: FileCategory = 'PROFILE_IMAGE'): Promise<Types.ObjectId | null> {
  const file = await FileModel.findById(fileId).lean();
  const source = file?.provider === 'LOCAL' && file.mimeType.startsWith('image/') ? localFilePath(file.key) : null;
  if (!file || !source) return null;
  const buffer = fs.readFileSync(source);
  const saved = saveLocalFile(owner.entityType, owner.entityId, category, source, buffer);
  const copy = await FileModel.create({ category, ...owner, provider: 'LOCAL', key: saved.key, url: saved.url, mimeType: file.mimeType, sizeBytes: buffer.length, uploadedBy: file.uploadedBy });
  return copy._id as Types.ObjectId;
}
