import { assignsAsOffice, menuGrantedPermissions, menuGrantScope, officeReadScope } from './menuGrants';

describe('Menu Access grants', () => {
  it('a ticked menu brings its module', () => {
    const menus = ['Call Enquiry Section::Call Enquiry List', 'Enquiry Section::Quick Booking'];
    expect(menuGrantScope(menus, 'customers', 'view')).toBe('ALL');
    expect(menuGrantScope(menus, 'customers', 'create')).toBe('ALL');
    expect(menuGrantScope(menus, 'leads', 'edit')).toBe('ALL');
    expect(menuGrantScope(menus, 'finance', 'view')).toBeUndefined();
  });

  it('matches a whole section and single menus', () => {
    expect(menuGrantScope(['Website Section::Hero Carousel'], 'marketing', 'edit')).toBe('ALL');
    expect(menuGrantScope(['Service Call Section::Home Appliance'], 'customers', 'edit')).toBe('ALL');
    expect(menuGrantScope(['Operations::Dispatch Board'], 'serviceRequests', 'assign')).toBe('ALL');
    expect(menuGrantScope(['Operations::Service Requests'], 'serviceRequests', 'assign')).toBeUndefined();
    expect(menuGrantScope(['Vendor App::App Updates'], 'config', 'manageSettings')).toBe('ALL');
    expect(menuGrantScope(['Vendor App::App Themes', 'Customer App::App Themes'], 'config', 'manageSettings')).toBeUndefined();
  });

  it('gives nothing without a list, for Dashboard alone, or for Menu Access', () => {
    expect(menuGrantScope(undefined, 'customers', 'view')).toBeUndefined();
    expect(menuGrantScope([], 'customers', 'view')).toBeUndefined();
    expect(menuGrantedPermissions(['Main::Dashboard', 'Communications::Notifications'])).toEqual([]);
    expect(menuGrantedPermissions(['Admin Section::Menu Access'])).toEqual([]);
    expect(menuGrantScope(['Admin Section::Roles & Permissions'], 'users', 'manageSettings')).toBeUndefined();
  });

  it('lists every module.action a list gives, for GET /auth/me', () => {
    expect(menuGrantedPermissions(['Customer Section::All Customers'])).toEqual([
      ...['view', 'create', 'edit', 'export'].map((action) => ({ module: 'customers', action })),
      { module: 'serviceRequests', action: 'view' },
      { module: 'serviceRequests', action: 'create' },
      { module: 'serviceRequests', action: 'assign' },
      { module: 'organization', action: 'view' },
    ]);
  });

  it('lets technician-role staff given All Bookings read any job and assign, but not change other jobs', () => {
    const menus = ['Customer Section::All Bookings'];
    expect(officeReadScope('EMPLOYEE', 'OWN', menus, 'serviceRequests', 'view')).toBe('ALL');
    expect(officeReadScope('EMPLOYEE', 'OWN', menus, 'serviceRequests', 'edit')).toBe('OWN');
    expect(officeReadScope('EMPLOYEE', 'OWN', undefined, 'serviceRequests', 'view')).toBe('OWN');
    expect(officeReadScope('EMPLOYEE', 'TEAM', menus, 'customers', 'view')).toBe('ALL');
    expect(officeReadScope('BRANCH_MANAGER', 'BRANCH', menus, 'serviceRequests', 'view')).toBe('BRANCH');
    expect(officeReadScope('EMPLOYEE', undefined, menus, 'serviceRequests', 'assign')).toBe('ALL');
    expect(assignsAsOffice('EMPLOYEE', menus)).toBe(true);
    expect(assignsAsOffice('EMPLOYEE', ['Service Call Section::Home Appliance'])).toBe(false);
    expect(assignsAsOffice('VENDOR_TECHNICIAN', menus)).toBe(false);
  });
});
