import { Response, NextFunction } from 'express';
import * as filesService from './files.service';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { UnauthorizedError, ValidationError, ForbiddenError, NotFoundError } from '../../lib/errors';
import { FileCategory } from './files.model';
import { AccessTokenPayload } from '../../lib/jwt';

// KYC proofs (PAN, cancelled cheque, GST certificate…) are private: the public
// GET /files endpoints never return them — the office reads them through
// GET /vendors/:id/kyc — and only office staff or that vendor's own
// owner/manager may attach one.
const PRIVATE_ENTITY_TYPES = ['VENDOR_KYC'];
const NOT_OFFICE = ['CUSTOMER', 'EMPLOYEE', 'TECHNICIAN', 'VENDOR_TECHNICIAN'];
function assertMayAttach(entityType: string, entityId: string, user: AccessTokenPayload) {
  if (!PRIVATE_ENTITY_TYPES.includes(entityType)) return;
  if (user.role === 'VENDOR_OWNER' || user.role === 'VENDOR_MANAGER') {
    if (user.vendorId && user.vendorId === entityId) return;
    throw new ForbiddenError('You can only upload documents for your own company');
  }
  if (NOT_OFFICE.includes(user.role)) throw new ForbiddenError('Only the office can upload KYC documents');
}

export async function signedUploadHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const result = filesService.requestSignedUpload(req.body);
    sendSuccess(res, result, 'Signed upload parameters generated successfully');
  } catch (err) {
    next(err);
  }
}

export async function confirmUploadHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    assertMayAttach(String(req.body?.entityType ?? ''), String(req.body?.entityId ?? ''), req.user);
    const file = await filesService.confirmUpload(req.body, req.user);
    sendSuccess(res, file, 'Upload confirmed successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

// multipart/form-data direct upload — the local-fallback counterpart to the
// signed-upload + confirm pair, per docs/lib/fileStorage.ts's documented gap
// (no S3-compatible store available in this environment).
export async function directUploadHandler(req: ScopedRequest & { file?: Express.Multer.File }, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    if (!req.file) {
      throw new ValidationError([{ field: 'file', code: 'REQUIRED_FIELD_MISSING', message: 'No file was uploaded' }]);
    }
    const { category, entityType, entityId } = req.body as { category: FileCategory; entityType: string; entityId: string };
    assertMayAttach(entityType, entityId, req.user);
    const file = await filesService.uploadLocal(
      {
        category,
        entityType,
        entityId,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        buffer: req.file.buffer,
      },
      req.user
    );
    sendSuccess(res, file, 'File uploaded successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function listFilesHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (PRIVATE_ENTITY_TYPES.includes(String(req.query.entityType ?? ''))) {
      sendSuccess(res, [], 'Files fetched successfully');
      return;
    }
    const files = await filesService.listFiles(req.query as never);
    sendSuccess(res, files, 'Files fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getFileHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const file = await filesService.getFile(paramAsString(req.params.id));
    if (PRIVATE_ENTITY_TYPES.includes(file.entityType)) throw new NotFoundError('File not found');
    sendSuccess(res, file, 'File fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function deleteFileHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const existing = await filesService.getFile(paramAsString(req.params.id));
    assertMayAttach(existing.entityType, existing.entityId.toString(), req.user);
    await filesService.deleteFile(paramAsString(req.params.id), req.user);
    sendSuccess(res, null, 'File deleted successfully');
  } catch (err) {
    next(err);
  }
}
