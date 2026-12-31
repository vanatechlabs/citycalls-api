import { RolePermissionModel } from '../modules/config/rolePermissions.model';
import type { Migration } from './runner';

/** Office rights over vendor money. Never given to a vendor's own login. */
export const VENDOR_MONEY_ACTIONS = ['approvePayout', 'markPayoutPaid', 'approveBank'] as const;
const FINANCE_ROLES = ['FINANCE_EXECUTIVE', 'ACCOUNTANT'];

/**
 * Adds the three new rights to the roles that do this work today. Only missing
 * rows are inserted, so a scope an admin has changed stays as it is. A finance
 * role that was stopped from seeing vendor money doesn't get to approve it.
 */
async function addVendorMoneyRights() {
  const stillSeeMoney = await RolePermissionModel.distinct('role', { role: { $in: FINANCE_ROLES }, module: 'vendors', action: 'viewFinancial' });
  const roles = ['SUPER_ADMIN', 'ADMIN', ...stillSeeMoney];
  let added = 0;
  for (const role of roles) {
    for (const action of VENDOR_MONEY_ACTIONS) {
      // Scope ALL: a vendor doesn't belong to one branch.
      const result = await RolePermissionModel.updateOne({ role, module: 'vendors', action }, { $setOnInsert: { dataScope: 'ALL' } }, { upsert: true });
      added += result.upsertedCount;
    }
  }
  return { added, roles, skipped: FINANCE_ROLES.filter((r) => !stillSeeMoney.includes(r)) };
}

export const permissionMigrations: Migration[] = [
  { id: '2026-12-31-vendor-money-rights', description: 'Separate rights to approve payouts, record payments and approve bank changes', up: addVendorMoneyRights },
];
