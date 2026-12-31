import fs from 'fs';
import { logActivity } from '../../lib/auditLog';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import { assertFileAllowed, documentTypeOf, localFilePath, saveLocalFile } from '../../lib/fileStorage';
import { AccessTokenPayload } from '../../lib/jwt';
import { FileModel } from '../files/files.model';
import { VendorPayoutModel } from '../vendors/vendorFinance.model';

// The bank slip or screenshot of a vendor payment. It can show account numbers
// of both sides, so it is kept with the private files (never on Cloudinary,
// never served from /uploads) and read through the payout it belongs to.

export const PROOF_MAX_BYTES = 10 * 1024 * 1024;
const PROOF = { entityType: 'VENDOR_PAYOUT', category: 'INVOICE_ATTACHMENT' } as const;
const EXTENSION = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' } as const;

/** Uploaded before "Mark paid" is pressed; mark-paid then names the file. */
export async function saveProof(payoutId: string, buffer: Buffer | undefined, actor: AccessTokenPayload): Promise<{ fileId: string }> {
  const mimeType = buffer ? documentTypeOf(buffer) : null;
  if (!buffer || !mimeType) throw new ValidationError([{ field: 'file', code: 'FILE_TYPE_NOT_ALLOWED', message: 'Send a photo (JPG or PNG) or a PDF.' }]);
  assertFileAllowed(PROOF.category, mimeType, buffer.length);
  const payout = await VendorPayoutModel.findById(payoutId).select('status').lean();
  if (!payout) throw new NotFoundError('Payout not found');
  if (payout.status === 'PAID') throw new ConflictError('This payout is already paid, so it can’t be changed.', 'PAYOUT_LOCKED');
  const saved = saveLocalFile(PROOF.entityType, payoutId, PROOF.category, `proof${EXTENSION[mimeType]}`, buffer, true);
  const file = await FileModel.create({ ...PROOF, entityId: payoutId, provider: 'LOCAL', key: saved.key, url: saved.url, mimeType, sizeBytes: buffer.length, uploadedBy: actor.sub });
  await logActivity({ entityType: PROOF.entityType, entityId: payoutId, user: actor, action: 'FILE_UPLOADED', module: 'vendors', newValue: { fileId: file._id } });
  return { fileId: file.id };
}

/** The proof of a paid payout. Every look at it is written down. */
export async function readProof(payoutId: string, actor: AccessTokenPayload): Promise<{ mimeType: string; body: Buffer }> {
  const payout = await VendorPayoutModel.findById(payoutId).select('evidenceFileId').lean();
  const file = payout?.evidenceFileId ? await FileModel.findOne({ _id: payout.evidenceFileId, entityType: PROOF.entityType, entityId: payoutId, deletedAt: null }).lean() : null;
  const path = file?.provider === 'LOCAL' ? localFilePath(file.key) : null;
  if (!file || !path) throw new NotFoundError('There is no payment proof for this payout');
  await logActivity({ entityType: 'VENDOR_PAYOUT_PROOF', entityId: payoutId, user: actor, action: 'PRIVATE_DOCUMENT_VIEWED', module: 'vendors', newValue: { fileId: file._id } });
  return { mimeType: file.mimeType, body: fs.readFileSync(path) };
}
