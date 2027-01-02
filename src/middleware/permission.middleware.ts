import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './auth.middleware';
import { getDataScope } from '../lib/permissionCache';
import { menuGrantScope, officeReadScope } from '../lib/menuGrants';
import { ForbiddenError, UnauthorizedError } from '../lib/errors';
import { DataScope } from '../modules/users/users.types';

export interface ScopedRequest extends AuthenticatedRequest {
  scope?: DataScope;
}

// Checks role-permission for {module, action} — or a menu ticked for the user
// in Menu Access that brings it (lib/menuGrants) — and attaches the resolved
// dataScope to req.scope for the controller/service to apply as a query filter.
// Per docs/05-user-roles-and-permissions.md and docs/17-security-and-audit.md §2.
export function requirePermission(moduleName: string, action: string) {
  return (req: ScopedRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError());
      return;
    }
    const scope = getDataScope(req.user.role, moduleName, action) ?? menuGrantScope(req.menuAccess, moduleName, action);
    if (!scope) {
      next(new ForbiddenError(`Role ${req.user.role} lacks permission for ${moduleName}.${action}`));
      return;
    }
    req.scope = scope;
    next();
  };
}

/**
 * requirePermission for the admin's single-job pages: technician-role staff
 * given office menus (All Bookings) open any job those menus cover, not only
 * their own (lib/menuGrants officeReadScope).
 */
export function requireOfficePermission(moduleName: string, action: string) {
  return (req: ScopedRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError());
      return;
    }
    const scope = officeReadScope(req.user.role, getDataScope(req.user.role, moduleName, action), req.menuAccess, moduleName, action);
    if (!scope) {
      next(new ForbiddenError(`Role ${req.user.role} lacks permission for ${moduleName}.${action}`));
      return;
    }
    req.scope = scope;
    next();
  };
}

export function optionalPermission(moduleName: string, action: string) {
  return (req: ScopedRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError());
      return;
    }
    req.scope = getDataScope(req.user.role, moduleName, action) ?? menuGrantScope(req.menuAccess, moduleName, action);
    next();
  };
}
