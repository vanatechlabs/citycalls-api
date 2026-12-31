import { contentMigrations } from './content.migrations';
import { customerAppMigrations } from './customerApp.migrations';
import { financeMigrations } from './finance.migrations';
import { lifecycleMigrations } from './lifecycle.migrations';
import { partnerMigrations } from './partners.migrations';
import { permissionMigrations } from './permissions.migrations';
import { workspaceMigrations } from './workspace.migrations';

// Order matters: permissions and masters first, then what builds on them.
export const ALL_MIGRATIONS = [
  ...permissionMigrations,
  ...partnerMigrations,
  ...customerAppMigrations,
  ...lifecycleMigrations,
  ...workspaceMigrations,
  ...financeMigrations,
  ...contentMigrations,
];
export const AUTOMATIC_MIGRATIONS = ALL_MIGRATIONS.filter((migration) => !migration.starter);
export { runMigrations, listMigrations, pendingSetup } from './runner';
