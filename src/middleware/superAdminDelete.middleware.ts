import { NextFunction, Request, Response } from 'express';
import { verifyAccessToken } from '../lib/jwt';
import { ForbiddenError } from '../lib/errors';

// Deleting a business record is a Super Admin right, enforced once here for
// every DELETE route, so a new route or a generous role grant can't open it
// by accident. Listed below are the DELETEs that aren't deletions of business
// records: a person's own session, phone token, address or unfinished upload.
// Files keep their own owner check (files.service).
const SELF_SERVICE: RegExp[] = [
  /^\/auth\/(me\/fcm-token|sessions(\/[^/]+)?)$/,
  /^\/customers\/me\/(addresses\/[^/]+|fcm-token|[a-z-]+\/[^/]+)$/,
  /^\/employees\/me\/fcm-token$/,
  /^\/files\/[^/]+$/,
  /^\/app-releases\/uploads\/[^/]+$/,
];

// Lists delete several records at once with a POST, which is still a delete.
const BULK_DELETE = /\/bulk-delete\/?$/i;

export function deleteNeedsSuperAdmin(path: string): boolean {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return !SELF_SERVICE.some((rule) => rule.test(clean));
}

export function superAdminDeleteGuard(req: Request, _res: Response, next: NextFunction) {
  const deletes = req.method === 'DELETE' || BULK_DELETE.test(req.path);
  if (!deletes || !deleteNeedsSuperAdmin(req.path)) return next();
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return next(); // the route's own auth answers 401
  try {
    const user = verifyAccessToken(header.slice('Bearer '.length));
    if (user.role === 'SUPER_ADMIN' && user.persona !== 'CUSTOMER') return next();
  } catch {
    return next();
  }
  next(new ForbiddenError('Only a Super Admin can delete this. Switch it off or archive it instead.'));
}
