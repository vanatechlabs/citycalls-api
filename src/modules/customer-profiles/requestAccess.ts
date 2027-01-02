import { NextFunction, Response } from 'express';
import { Types } from 'mongoose';
import { ForbiddenError, UnauthorizedError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { menuGrantScope, officeReadScope } from '../../lib/menuGrants';
import { getDataScope } from '../../lib/permissionCache';
import { hasAnyMenu, isExemptFromMenuAccess, menusForApiPath } from '../../middleware/menuAccess.middleware';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { EmployeeModel } from '../employees/employees.model';
import { BranchModel, SubBranchModel } from '../organization/organization.model';
import { NON_OFFICE_ROLES } from '../registrations/registrations.service';
import { UserModel } from '../users/users.model';
import type { DataScope } from '../users/users.types';

// Who may use the customer workspace, and which calls and jobs they see in it.

export type Filter = Record<string, unknown>;

/** The person looking at the workspace, with everything needed to decide what they see and may do. */
export interface Viewer {
  user: AccessTokenPayload;
  menuAccess?: string[];
}

export function viewerOf(req: ScopedRequest): Viewer {
  if (!req.user) throw new UnauthorizedError();
  return { user: req.user, menuAccess: req.menuAccess };
}

// Technician-role staff given All Bookings read every booking it covers (lib/menuGrants officeReadScope).
export const scopeFor = ({ user, menuAccess }: Viewer, module: string, action: string): DataScope | undefined =>
  officeReadScope(user.role, getDataScope(user.role, module, action), menuAccess, module, action);

/** The two checks every write goes through: role permission, then the menus ticked for this person. */
export function mayWrite(viewer: Viewer, module: string, action: string, apiPath: string): boolean {
  if (!scopeFor(viewer, module, action)) return false;
  if (!viewer.menuAccess || isExemptFromMenuAccess(viewer.user.role)) return true;
  const menus = menusForApiPath(apiPath);
  return !menus || hasAnyMenu(viewer.menuAccess, menus);
}

/**
 * Technician-role staff whose role changes only their own jobs (OWN) get the
 * job buttons on the jobs given to them only — the job endpoints check the
 * same, so other rows would only answer "not found".
 */
export function mayChangeJob(job: { assigneeType?: string; assigneeId?: unknown }, viewer: Viewer): boolean {
  const { user } = viewer;
  if (!['EMPLOYEE', 'TECHNICIAN'].includes(user.role) || scopeFor(viewer, 'serviceRequests', 'edit') !== 'OWN') return true;
  return job.assigneeType === 'EMPLOYEE' && !!user.employeeId && String(job.assigneeId) === user.employeeId;
}

/**
 * Customer lists are for the office. App customers, technicians and partner
 * staff hold customers.view for their own bookings only, and would otherwise
 * read everyone's name, mobile and address here. A menu ticked for one of them
 * by a Super Admin still opens it.
 */
export function officeOnly(req: ScopedRequest, _res: Response, next: NextFunction): void {
  const role = req.user?.role ?? '';
  if (NON_OFFICE_ROLES.includes(role) && !menuGrantScope(req.menuAccess, 'customers', 'view')) {
    next(new ForbiddenError('Only office staff can open customer lists'));
    return;
  }
  next();
}

/** Deleting many customers or bookings at once: Super Admin only (as deleting a call). */
export function superAdminOnly(req: ScopedRequest, _res: Response, next: NextFunction): void {
  if (req.user?.role !== 'SUPER_ADMIN') {
    next(new ForbiddenError('Only Super Admin can delete'));
    return;
  }
  next();
}

export const oid = (id: string | Types.ObjectId) => new Types.ObjectId(String(id));
const NOTHING: Filter = { _id: null };

/** Jobs this person may see; null when they may not see jobs at all. */
export async function jobScopeFilter(viewer: Viewer): Promise<Filter | null> {
  const { user } = viewer;
  const scope = scopeFor(viewer, 'serviceRequests', 'view');
  switch (scope) {
    case undefined: return null;
    case 'ALL': return {};
    case 'BRANCH': return user.branchId ? { branchId: oid(user.branchId) } : NOTHING;
    case 'SUB_BRANCH': return user.subBranchId ? { subBranchId: oid(user.subBranchId) } : NOTHING;
    case 'TEAM': {
      if (!user.teamId) return NOTHING;
      const members = await EmployeeModel.find({ teamId: user.teamId }).select('_id').lean();
      return { $or: [{ assigneeType: 'TEAM', assigneeId: oid(user.teamId) }, { assigneeType: 'EMPLOYEE', assigneeId: { $in: members.map((m) => m._id) } }] };
    }
    case 'VENDOR': return user.vendorId ? { assigneeType: 'VENDOR', assigneeId: oid(user.vendorId) } : NOTHING;
    default: return {
      $or: [{ createdBy: oid(user.sub) }, ...(user.employeeId ? [{ assigneeType: 'EMPLOYEE', assigneeId: oid(user.employeeId) }] : [])],
    };
  }
}

/**
 * Website and phone calls not yet turned into a job. They carry no branch, so
 * it is worked out: the call's owner first, else the pincode. A pincode no
 * branch covers is shown to every branch, or nobody would pick the call up.
 */
export async function callScopeFilter(viewer: Viewer): Promise<Filter | null> {
  const { user } = viewer;
  const scope = scopeFor(viewer, 'customers', 'view');
  const ownedBy = async (staff: Filter, offices: Filter[]) => {
    const people = await UserModel.find(staff).select('_id').lean();
    return [...offices, { 'callOwner.type': 'STAFF', 'callOwner.refId': { $in: people.map((p) => p._id) } }];
  };
  switch (scope) {
    case undefined: return null;
    case 'ALL': return {};
    case 'BRANCH': {
      if (!user.branchId) return NOTHING;
      const branchId = oid(user.branchId);
      const [own, others, subBranches] = await Promise.all([
        BranchModel.findById(branchId).select('coverage.pinCodes').lean(),
        BranchModel.find({ _id: { $ne: branchId }, active: true }).select('coverage.pinCodes').lean(),
        SubBranchModel.find({ branchId }).select('_id').lean(),
      ]);
      const mine = new Set(own?.coverage?.pinCodes ?? []);
      const elsewhere = [...new Set(others.flatMap((b) => b.coverage?.pinCodes ?? []))].filter((pin) => !mine.has(pin));
      return {
        $or: [
          ...await ownedBy({ branchId }, [
            { 'callOwner.type': 'BRANCH', 'callOwner.refId': branchId },
            { 'callOwner.type': 'SUB_BRANCH', 'callOwner.refId': { $in: subBranches.map((s) => s._id) } },
          ]),
          { callOwner: { $exists: false }, pincode: { $nin: elsewhere } },
        ],
      };
    }
    case 'SUB_BRANCH':
      if (!user.subBranchId) return NOTHING;
      return { $or: await ownedBy({ subBranchId: oid(user.subBranchId) }, [{ 'callOwner.type': 'SUB_BRANCH', 'callOwner.refId': oid(user.subBranchId) }]) };
    case 'TEAM':
      if (!user.teamId) return NOTHING;
      return { $or: await ownedBy({ $or: [{ teamId: oid(user.teamId) }, { _id: oid(user.sub) }] }, []) };
    case 'VENDOR': return NOTHING;
    default: return { $or: [{ 'callOwner.type': 'STAFF', 'callOwner.refId': oid(user.sub) }, { 'createdBy.userId': oid(user.sub) }] };
  }
}
