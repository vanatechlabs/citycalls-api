import { NextFunction, Response } from 'express';
import { getDataScope } from '../../lib/permissionCache';
import { menuGrantScope } from '../../lib/menuGrants';
import { ForbiddenError, UnauthorizedError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { DataScope } from '../users/users.types';
import { ScopedRequest } from '../../middleware/permission.middleware';

// Seeing vendor money, approving it and recording that it was paid are three
// different rights. The last two belong to our office only.
export type PayoutAction = 'approvePayout' | 'markPayoutPaid';

const VENDOR_SIDE_ROLES = ['VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN', 'OUTSOURCED_PARTNER'];

/** Someone who gets paid here. Also catches a custom role on a vendor's login. */
export const isVendorSide = (user: AccessTokenPayload): boolean => VENDOR_SIDE_ROLES.includes(user.role) || !!user.vendorId;

/** The scope a person has for approving or paying; undefined = not allowed. */
export function payoutScope(user: AccessTokenPayload, menuAccess: string[] | undefined, action: PayoutAction): DataScope | undefined {
  if (isVendorSide(user)) return undefined;
  const scopeFor = (name: string) => getDataScope(user.role, 'vendors', name) ?? menuGrantScope(menuAccess, 'vendors', name);
  const scope = scopeFor(action)
    // Someone ticked for the Payouts menu could always do both.
    ?? (menuAccess?.includes('Vendor App::Payouts') ? 'ALL' : undefined)
    // Until the migration has added the new rights (Super Admin always gets
    // them), the old single right still counts, or the office could not pay.
    ?? (getDataScope('SUPER_ADMIN', 'vendors', action) ? undefined : scopeFor('viewFinancial'));
  // A scope tied to a vendor or to one's own records is never an office right.
  return scope === 'VENDOR' ? undefined : scope;
}

export function requirePayoutAction(action: PayoutAction) {
  return (req: ScopedRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) { next(new UnauthorizedError()); return; }
    if (isVendorSide(req.user)) { next(new ForbiddenError('Vendor accounts cannot create, approve or settle their own payouts')); return; }
    const scope = payoutScope(req.user, req.menuAccess, action);
    if (!scope) {
      next(new ForbiddenError(action === 'approvePayout' ? 'You are not allowed to approve or change vendor payouts' : 'You are not allowed to record vendor payments'));
      return;
    }
    req.scope = scope;
    next();
  };
}

/** For screens about every vendor's money: office people who may see it. */
export function requireOfficeView(req: ScopedRequest, _res: Response, next: NextFunction): void {
  if (!req.user) { next(new UnauthorizedError()); return; }
  const scope = getDataScope(req.user.role, 'vendors', 'viewFinancial') ?? menuGrantScope(req.menuAccess, 'vendors', 'viewFinancial');
  if (!scope || scope === 'VENDOR' || isVendorSide(req.user)) { next(new ForbiddenError('You are not allowed to see vendor payouts')); return; }
  req.scope = scope;
  next();
}
