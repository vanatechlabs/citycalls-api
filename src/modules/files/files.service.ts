import { FileModel, FileCategory } from './files.model';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { isPrivateEntity } from './privateFiles';
import {
  isCloudinaryEnabled,
  getCloudinarySignedParams,
  saveLocalFile,
  deleteLocalFile,
  deleteCloudinaryFile,
  assertFileAllowed,
  documentTypeOf,
} from '../../lib/fileStorage';
import { logActivity } from '../../lib/auditLog';
import { AccessTokenPayload } from '../../lib/jwt';

interface SignedUploadInput {
  category: FileCategory;
  entityType: string;
  entityId: string;
}

// Per docs/10-api-standards.md §9: signed-upload flow when Cloudinary is
// enabled, falls back to a direct-upload endpoint reference otherwise.
export function requestSignedUpload(input: SignedUploadInput) {
  // A Cloudinary link opens for anyone who has it, so private papers never go there.
  if (isCloudinaryEnabled() && !isPrivateEntity(input.entityType)) {
    return getCloudinarySignedParams(input.entityType, input.entityId, input.category);
  }
  return { mode: 'LOCAL' as const, uploadUrl: '/api/v1/files/upload' };
}

interface ConfirmUploadInput extends SignedUploadInput {
  publicId: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
}

export async function confirmUpload(input: ConfirmUploadInput, actor: AccessTokenPayload) {
  assertFileAllowed(input.category, input.mimeType, input.sizeBytes);

  const file = await FileModel.create({
    category: input.category,
    entityType: input.entityType,
    entityId: input.entityId,
    provider: 'CLOUDINARY',
    key: input.publicId,
    url: input.url,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    uploadedBy: actor.sub,
  });

  await logActivity({
    entityType: input.entityType,
    entityId: input.entityId,
    user: actor,
    action: 'FILE_UPLOADED',
    module: 'files',
    newValue: { fileId: file._id, category: input.category },
  });

  return file;
}

interface DirectUploadInput extends SignedUploadInput {
  originalName: string;
  mimeType: string;
  buffer: Buffer;
}

export async function uploadLocal(input: DirectUploadInput, actor: AccessTokenPayload) {
  assertFileAllowed(input.category, input.mimeType, input.buffer.length);
  const isPrivate = isPrivateEntity(input.entityType);
  if (isPrivate && documentTypeOf(input.buffer) !== input.mimeType) {
    throw new ValidationError([{ field: 'file', code: 'FILE_TYPE_NOT_ALLOWED', message: 'Send a photo (JPG or PNG) or a PDF.' }]);
  }

  const saved = saveLocalFile(input.entityType, input.entityId, input.category, input.originalName, input.buffer, isPrivate);

  const file = await FileModel.create({
    category: input.category,
    entityType: input.entityType,
    entityId: input.entityId,
    provider: 'LOCAL',
    key: saved.key,
    url: saved.url,
    mimeType: input.mimeType,
    sizeBytes: input.buffer.length,
    uploadedBy: actor.sub,
  });

  await logActivity({
    entityType: input.entityType,
    entityId: input.entityId,
    user: actor,
    action: 'FILE_UPLOADED',
    module: 'files',
    newValue: { fileId: file._id, category: input.category },
  });

  return file;
}

export async function deleteFile(id: string, actor: AccessTokenPayload) {
  const file = await FileModel.findById(id);
  if (!file || file.deletedAt) throw new NotFoundError('File not found');

  if (file.provider === 'CLOUDINARY') {
    await deleteCloudinaryFile(file.key);
  } else {
    deleteLocalFile(file.key);
  }

  file.deletedAt = new Date();
  await file.save();

  await logActivity({
    entityType: file.entityType,
    entityId: file.entityId.toString(),
    user: actor,
    action: 'FILE_DELETED',
    module: 'files',
    oldValue: { fileId: file._id },
  });

  return file;
}

export async function getFile(id: string) {
  const file = await FileModel.findById(id);
  if (!file || file.deletedAt) throw new NotFoundError('File not found');
  return file;
}

interface ListFilesParams {
  entityType: string;
  entityId: string;
  category?: FileCategory;
}

// Powers gallery views (e.g. a Catalog Service's or Brand's attached media) —
// the signed-upload/confirm/delete endpoints above only ever dealt with one
// file at a time, so nothing previously exposed "every file for this entity".
export async function listFiles(params: ListFilesParams) {
  const filter: Record<string, unknown> = {
    entityType: params.entityType,
    entityId: params.entityId,
    deletedAt: { $exists: false },
  };
  if (params.category) filter.category = params.category;
  return FileModel.find(filter).sort({ createdAt: -1 });
}

/** A portrait customers may see. It must have been uploaded as one: an ID proof can never be shown as a photo. */
export async function assertPublicPhoto(fileId: string | undefined, entityType: string, uploadedBy?: string): Promise<void> {
  if (!fileId) return;
  const ok = await FileModel.exists({ _id: fileId, entityType, category: 'PROFILE_IMAGE', ...(uploadedBy ? { uploadedBy } : {}), deletedAt: { $exists: false } });
  if (!ok) throw new ValidationError([{ field: 'profilePhotoFileId', code: 'PHOTO_NOT_FOUND', message: 'The photo could not be used. Please upload it again.' }]);
}

/** File id → address of the picture. */
export async function fileUrls(fileIds: unknown[]): Promise<Map<string, string>> {
  const ids = fileIds.filter(Boolean);
  const files = ids.length ? await FileModel.find({ _id: { $in: ids }, deletedAt: { $exists: false } }).select('url').lean() : [];
  return new Map(files.map((f) => [String(f._id), f.url]));
}
