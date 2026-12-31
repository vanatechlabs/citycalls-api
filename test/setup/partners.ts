import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Types } from 'mongoose';
import { localFilePath } from '../../src/lib/fileStorage';
import { loadPermissionCache } from '../../src/lib/permissionCache';
import { signAccessToken } from '../../src/lib/jwt';
import { OtpModel } from '../../src/modules/auth/otp.model';
import { MasterModel } from '../../src/modules/config/master.model';
import { FileModel } from '../../src/modules/files/files.model';
import { RolePermissionModel } from '../../src/modules/config/rolePermissions.model';
import { BranchModel, SubBranchModel, TeamModel } from '../../src/modules/organization/organization.model';
import { UserModel } from '../../src/modules/users/users.model';
import { DataScope } from '../../src/modules/users/users.types';

// Shared set-up of the partner tests: the real role rights of scripts/seed.ts
// for the people involved, a small Skill Master, and one branch with a team.
// All people and numbers are made up.

const CRUD = ['view', 'create', 'edit'];
const RIGHTS: [string, string, string[], DataScope][] = [
  ...['SUPER_ADMIN', 'ADMIN'].flatMap((role): [string, string, string[], DataScope][] => [
    ...['users', 'organization', 'employees', 'config', 'serviceRequests', 'files'].map((m): [string, string, string[], DataScope] => [role, m, [...CRUD, 'assign'], 'ALL']),
    [role, 'vendors', [...CRUD, 'viewFinancial', 'approvePayout', 'markPayoutPaid', 'approveBank'], 'ALL'],
  ]),
  ['SUPER_ADMIN', 'users', ['manageSettings'], 'ALL'],
  ['BRANCH_MANAGER', 'organization', CRUD, 'BRANCH'],
  ['BRANCH_MANAGER', 'employees', CRUD, 'BRANCH'],
  ['BRANCH_MANAGER', 'vendors', ['view'], 'ALL'],
  ['SUB_BRANCH_ADMIN', 'employees', CRUD, 'SUB_BRANCH'],
  ['TEAM_LEAD', 'employees', ['view'], 'TEAM'],
  ['EMPLOYEE', 'employees', ['view', 'edit'], 'OWN'],
  ['TECHNICIAN', 'employees', ['view', 'edit'], 'OWN'],
  ['FINANCE_EXECUTIVE', 'vendors', ['view', 'viewFinancial'], 'BRANCH'],
  ['FINANCE_EXECUTIVE', 'vendors', ['approvePayout', 'markPayoutPaid', 'approveBank'], 'ALL'],
  ['VENDOR_OWNER', 'vendors', ['view', 'edit', 'viewFinancial'], 'VENDOR'],
  ['VENDOR_MANAGER', 'vendors', ['view', 'edit'], 'VENDOR'],
  ['VENDOR_TECHNICIAN', 'vendors', ['view'], 'OWN'],
  ['CUSTOMER', 'serviceRequests', ['view', 'create'], 'OWN'],
];

export async function setUpRights(): Promise<void> {
  await RolePermissionModel.deleteMany({});
  await RolePermissionModel.insertMany(RIGHTS.flatMap(([role, module, actions, dataScope]) => actions.map((action) => ({ role, module, action, dataScope }))));
  await loadPermissionCache();
}

export async function setUpSkills(): Promise<void> {
  await MasterModel.insertMany([
    { masterType: 'BUSINESS_CATEGORY', key: 'HOME_APPLIANCES', label: 'Home Appliances', sortOrder: 0 },
    { masterType: 'BUSINESS_CATEGORY', key: 'PEST_CONTROL', label: 'Pest Control', sortOrder: 1 },
    { masterType: 'SKILL', key: 'AC_SERVICE', label: 'AC servicing', meta: { businessCategories: ['HOME_APPLIANCES'] } },
    { masterType: 'SKILL', key: 'FRIDGE_REPAIR', label: 'Refrigerator repair', meta: { businessCategories: ['HOME_APPLIANCES'], aliases: ['Fridge'] } },
    { masterType: 'SKILL', key: 'TERMITE', label: 'Termite treatment', meta: { businessCategories: ['PEST_CONTROL'], certificateRequired: true } },
  ]);
}

export async function setUpBranch(name = 'Noida', code = 'NOI') {
  const branch = await BranchModel.create({ name, code, coverage: { pinCodes: ['201301'], states: ['Uttar Pradesh'] } });
  const subBranch = await SubBranchModel.create({ branchId: branch._id, name: `${name} East`, code: `${code}E` });
  const team = await TeamModel.create({ branchId: branch._id, name: `${name} team` });
  return { branch, subBranch, team };
}

let next = 0;
/** A signed-in person: the user record and the header to send. */
export async function signedIn(role: string, more: Record<string, unknown> = {}) {
  const user = await UserModel.create({ name: `${role} person`, mobile: `90001${String(++next).padStart(5, '0')}`, passwordHash: 'x', role, status: 'ACTIVE', ...more });
  const text = (value: unknown) => (value ? String(value) : undefined);
  const token = signAccessToken({ sub: user.id, role: role as never, branchId: text(more.branchId), subBranchId: text(more.subBranchId), teamId: text(more.teamId), vendorId: text(more.vendorId) });
  return { user, id: user.id as string, header: { Authorization: `Bearer ${token}` } };
}

/** As if this code had been sent to the number. */
export const giveOtp = (mobile: string, purpose = 'LOGIN', more: Record<string, unknown> = {}) => OtpModel.create({
  mobile, purpose, otpHash: crypto.createHash('sha256').update('123456').digest('hex'), expiresAt: new Date(Date.now() + 60_000), ...more,
});

export const newId = () => new Types.ObjectId().toString();

/** Removes the uploads a test made, and their folders when nothing else is in them. */
export async function removeUploads(): Promise<void> {
  const root = path.resolve(__dirname, '..', '..', 'uploads');
  for (const { key } of await FileModel.find({ provider: 'LOCAL' }).select('key').lean()) {
    const file = localFilePath(key);
    if (!file) continue;
    fs.unlinkSync(file);
    for (let dir = path.dirname(file); dir !== root && dir.startsWith(root + path.sep) && !fs.readdirSync(dir).length; dir = path.dirname(dir)) fs.rmdirSync(dir);
  }
}

export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3, 4, 5]);
export const PDF = Buffer.from('%PDF-1.4 test');
