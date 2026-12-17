import { Types } from 'mongoose';
import { UserModel } from '../modules/users/users.model';
import { Role } from '../modules/users/users.types';

// Who a signed-in user is right now. The access token keeps the role it was
// issued with until it expires, so a role changed in Staff & Team Members
// would otherwise only apply after the next refresh (a user made Super Admin
// kept getting "Role EMPLOYEE lacks permission…"). Auth and Menu Access read
// the current values from here instead — cached briefly per user and
// cleared whenever the user is changed.
export interface UserAccess {
  role: Role;
  status: string;
  branchId?: string;
  subBranchId?: string;
  teamId?: string;
  vendorId?: string;
  menuAccess?: string[];
}

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; access: UserAccess | null }>();

// null = no such user.
export async function loadUserAccess(userId: string): Promise<UserAccess | null> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.access;
  const user = Types.ObjectId.isValid(userId)
    ? await UserModel.findById(userId).select('role status branchId subBranchId teamId vendorId menuAccess').lean()
    : null;
  const access: UserAccess | null = user
    ? {
      role: user.role as Role,
      status: user.status,
      branchId: user.branchId?.toString(),
      subBranchId: user.subBranchId?.toString(),
      teamId: user.teamId?.toString(),
      vendorId: user.vendorId?.toString(),
      menuAccess: user.menuAccess,
    }
    : null;
  cache.set(userId, { at: Date.now(), access });
  return access;
}

export function clearUserAccessCache(userId: string) {
  cache.delete(userId);
}
