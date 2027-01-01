import mongoose from 'mongoose';
import { RolePermissionModel } from '../config/rolePermissions.model';
import { NON_OFFICE_ROLES } from '../registrations/registrations.service';

// All Customer List / All Bookings → Assign for every office user, not only
// Super Admin / Admin / branch heads: each office role that can edit customers
// (call executives, customer support, sales, team leads, custom roles…) may
// also see, make and assign jobs, over the same customers it already covers.
// Runs once; anything changed later in Roles & Permissions stays as set.
const MIGRATION_ID = 'office-roles-can-assign';
const JOB_ACTIONS = ['view', 'create', 'assign'];

export async function grantAssignToOfficeRoles() {
  const migrations = mongoose.connection.db!.collection<{ _id: string; appliedAt: Date }>('appMigrations');
  const first = await migrations.updateOne({ _id: MIGRATION_ID }, { $setOnInsert: { appliedAt: new Date() } }, { upsert: true });
  if (first.upsertedCount !== 1) return;

  const editors = await RolePermissionModel.find({ module: 'customers', action: 'edit', role: { $nin: NON_OFFICE_ROLES } }).select('role dataScope').lean();
  const granted: string[] = [];
  for (const { role, dataScope } of editors) {
    for (const action of JOB_ACTIONS) {
      // (a permission the role already has keeps its own scope)
      const result = await RolePermissionModel.updateOne(
        { role, module: 'serviceRequests', action },
        { $setOnInsert: { role, module: 'serviceRequests', action, dataScope } },
        { upsert: true },
      );
      if (result.upsertedCount) granted.push(`${role}.${action}`);
    }
  }
  if (granted.length) console.log(`[permissions] Assign for office roles: ${granted.join(', ')}`);
}
