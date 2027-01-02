import { DataScope } from '../modules/users/users.types';

// Admin Section → Menu Access: a menu the Super Admin ticks for someone works
// for them even when their role lacks it — the menu brings its module's
// permission along (on top of the role, data scope ALL). Keys are the admin
// sidebar's "<Section>::<Menu>"; "<Section>::*" = every menu of the section.
// Dashboard / Notifications need no module; Menu Access and editing roles stay
// Super Admin only.
const USE = ['view', 'create', 'edit', 'export'];
const SETTINGS = ['view', 'edit', 'manageSettings'];

const MENU_GRANTS: { key: string; module: string; actions: string[] }[] = [
  ...['Website Section', 'Customer App', 'Blog Section', 'Background Section', 'SEO Section', 'Pages Section'].map((section) => ({
    key: `${section}::*`, module: 'marketing', actions: USE,
  })),
  { key: 'Communications::Campaigns', module: 'marketing', actions: USE },
  ...['Service Call Section', 'Help Now Call Section', 'HiGlow Call Section', 'Call Enquiry Section', 'Customer Section', 'Customers'].map((section) => ({
    key: `${section}::*`, module: 'customers', actions: USE,
  })),
  // All Customer List / All Bookings: see any booking, make a call a job and
  // assign a technician (the Assign sheet's branch picker reads the branch list).
  { key: 'Customer Section::*', module: 'serviceRequests', actions: ['view', 'create', 'assign'] },
  { key: 'Customer Section::*', module: 'organization', actions: ['view'] },
  { key: 'Beauty & Salon::Beauty Customers', module: 'customers', actions: USE },
  { key: 'Catalog::Service Area Waitlist', module: 'customers', actions: USE },
  { key: 'Enquiry Section::*', module: 'leads', actions: USE },
  { key: 'Leads::Pipeline', module: 'leads', actions: USE },
  { key: 'Leads::Bulk Import', module: 'leads', actions: [...USE, 'import'] },
  { key: 'Beauty & Salon::Beauty Services', module: 'catalog', actions: USE },
  { key: 'Catalog::Services', module: 'catalog', actions: USE },
  { key: 'Catalog::Brands & Models', module: 'catalog', actions: USE },
  { key: 'Beauty & Salon::Beauty Requests', module: 'serviceRequests', actions: USE },
  { key: 'Operations::Service Requests', module: 'serviceRequests', actions: USE },
  { key: 'Operations::Dispatch Board', module: 'serviceRequests', actions: [...USE, 'assign'] },
  { key: 'Calls::*', module: 'calls', actions: USE },
  { key: 'Workforce::Employees', module: 'employees', actions: USE },
  { key: 'Workforce::Availability', module: 'employees', actions: USE },
  { key: 'Workforce::Vendors', module: 'vendors', actions: [...USE, 'viewFinancial'] },
  // Vendor App holds the whole field force — staff, partner vendors and the
  // teams mixing both — so each menu brings only its own module.
  { key: 'Vendor App::Employees', module: 'employees', actions: USE },
  { key: 'Vendor App::Availability', module: 'employees', actions: USE },
  { key: 'Vendor App::Teams', module: 'organization', actions: USE },
  ...['Vendors', 'Partner Requests', 'KYC Review', 'Coverage Map', 'App Themes', 'App Settings'].map((menu) => ({
    key: `Vendor App::${menu}`, module: 'vendors', actions: USE,
  })),
  { key: 'Vendor App::Payouts', module: 'vendors', actions: [...USE, 'viewFinancial'] },
  { key: 'Vendor App::Vendors', module: 'vendors', actions: ['viewFinancial'] },
  { key: 'Vendor App::Live Technicians', module: 'serviceRequests', actions: ['view', 'assign'] },
  { key: 'Finance::*', module: 'finance', actions: [...USE, 'viewFinancial'] },
  { key: 'Quality Assurance::Happy Calls', module: 'happyCalls', actions: USE },
  { key: 'Quality Assurance::Reopen Requests', module: 'happyCalls', actions: USE },
  { key: 'Quality Assurance::Complaints', module: 'complaints', actions: USE },
  { key: 'Communications::Templates', module: 'config', actions: SETTINGS },
  { key: 'Customer App::App Updates', module: 'config', actions: SETTINGS },
  { key: 'Vendor App::App Updates', module: 'config', actions: SETTINGS },
  { key: 'Analytics & Intelligence::Reports', module: 'reports', actions: ['view', 'export'] },
  { key: 'Analytics & Intelligence::AI Settings', module: 'ai', actions: ['view', 'create', 'manageSettings'] },
  { key: 'System & Data::Audit Logs', module: 'config', actions: SETTINGS },
  ...['customers', 'leads', 'serviceRequests', 'calls', 'finance'].map((module) => ({
    key: 'System & Data::Import/Export', module, actions: ['export'],
  })),
  { key: 'Organization::*', module: 'organization', actions: USE },
  { key: 'Admin Section::Roles & Permissions', module: 'users', actions: ['view'] },
  { key: 'Admin Section::Staff & Team Members', module: 'users', actions: ['view', 'create', 'edit'] },
  ...['Navbar List', 'Masters', 'Server Management', 'Settings'].map((menu) => ({
    key: `Admin Section::${menu}`, module: 'config', actions: SETTINGS,
  })),
];

const onList = (menuAccess: string[], key: string) =>
  key.endsWith('::*') ? menuAccess.some((m) => m.startsWith(key.slice(0, -1))) : menuAccess.includes(key);

// The scope a user's ticked menus give for module.action (undefined = none).
export function menuGrantScope(menuAccess: string[] | undefined, moduleName: string, action: string): DataScope | undefined {
  if (!menuAccess?.length) return undefined;
  const granted = MENU_GRANTS.some((g) => g.module === moduleName && g.actions.includes(action) && onList(menuAccess, g.key));
  return granted ? 'ALL' : undefined;
}

// Company staff on a technician role: on their own they reach only the jobs
// given to them or their team (the vendor app's scopes).
const OWN_JOB_STAFF = ['EMPLOYEE', 'TECHNICIAN'];

/**
 * Staff on a technician role (EMPLOYEE / TECHNICIAN) whom the Super Admin gave
 * office menus read those menus as office staff: where the role reaches only
 * their own or their team's records, a ticked menu covering the module lifts
 * a read to the menu's ALL (All Bookings then lists every call, as All
 * Customer List does). Reads only, and only on the admin's workspace and
 * single-job pages — the vendor app's My Jobs list keeps the role's scope.
 */
export function officeReadScope(role: string, roleScope: DataScope | undefined, menuAccess: string[] | undefined, moduleName: string, action: string): DataScope | undefined {
  const menu = menuGrantScope(menuAccess, moduleName, action);
  if (!roleScope) return menu;
  return action === 'view' && (roleScope === 'OWN' || roleScope === 'TEAM') && OWN_JOB_STAFF.includes(role) && menu ? menu : roleScope;
}

/** Technician-role staff given a menu that assigns jobs (All Bookings, Dispatch Board): the office's assigning screens open for them. */
export function assignsAsOffice(role: string, menuAccess: string[] | undefined): boolean {
  return OWN_JOB_STAFF.includes(role) && !!menuGrantScope(menuAccess, 'serviceRequests', 'assign');
}

// Every module.action the ticked menus give — merged into GET /auth/me so the
// admin shows (and enables) those menus.
export function menuGrantedPermissions(menuAccess: string[] | undefined): { module: string; action: string }[] {
  if (!menuAccess?.length) return [];
  return MENU_GRANTS.filter((g) => onList(menuAccess, g.key)).flatMap((g) => g.actions.map((action) => ({ module: g.module, action })));
}
