import { Request, Response, NextFunction } from 'express';
import { verifyAccessToken, AccessTokenPayload } from '../lib/jwt';
import { UnauthorizedError } from '../lib/errors';
import { loadUserAccess } from '../lib/userAccess';

export interface AuthenticatedRequest extends Request {
  user?: AccessTokenPayload;
}

// Verifies the JWT and attaches the decoded payload to req.user — with the
// user's current role, status and branch from the database (lib/userAccess),
// so a role change applies right away instead of when the token expires.
// Per docs/17-security-and-audit.md §1-2.
export async function authMiddleware(req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    next(new UnauthorizedError('Missing or malformed Authorization header'));
    return;
  }

  let payload: AccessTokenPayload;
  try {
    payload = verifyAccessToken(header.slice('Bearer '.length));
  } catch {
    next(new UnauthorizedError('Invalid or expired access token'));
    return;
  }

  try {
    const access = await loadUserAccess(payload.sub);
    if (!access || access.status !== 'ACTIVE') {
      next(new UnauthorizedError('Account is no longer active'));
      return;
    }
    const { role, branchId, subBranchId, teamId, vendorId } = access;
    req.user = { ...payload, role, branchId, subBranchId, teamId, vendorId };
    next();
  } catch (error) {
    next(error);
  }
}
