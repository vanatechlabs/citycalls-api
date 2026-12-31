import fs from 'fs';
import path from 'path';
import mongoose, { Types } from 'mongoose';
import ts from 'typescript';
import { loadPermissionCache } from '../../src/lib/permissionCache';
import { loadStatusEngineCache } from '../../src/lib/statusEngine';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import { ServiceModel } from '../../src/modules/catalog/catalog.model';
import { MasterModel } from '../../src/modules/config/master.model';
import { RolePermissionModel } from '../../src/modules/config/rolePermissions.model';
import { StatusTransitionModel } from '../../src/modules/config/statusTransition.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { DispatchSettings, DEFAULT_DISPATCH_SETTINGS, DispatchSettingsModel } from '../../src/modules/dispatch/dispatchSettings';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import type { PartnerProfile } from '../../src/modules/onboarding/partnerProfile';
import { BranchModel } from '../../src/modules/organization/organization.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { VendorModel, VendorTechnicianModel } from '../../src/modules/vendors/vendors.model';
import { setUpBranch, setUpSkills, signedIn } from './partners';

// Shared set-up of the tests about jobs: the real role rights and the real
// status matrix, one service per line of work, and people who can or can't do
// them. All people and numbers are made up.

/** The tables of scripts/seed.ts, without running it: importing that file would start seeding. */
function seedTables(): { PERMISSIONS: object[]; STATUS_TRANSITIONS: object[]; SERVICE_REQUEST_TRANSITIONS: object[]; FINANCE_TRANSITIONS: object[] } {
  const file = path.resolve(__dirname, '../../scripts/seed.ts');
  const tables = fs.readFileSync(file, 'utf8').split('async function seed()')[0];
  const { outputText } = ts.transpileModule(`${tables}\nmodule.exports = { PERMISSIONS, STATUS_TRANSITIONS, SERVICE_REQUEST_TRANSITIONS, FINANCE_TRANSITIONS };`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const module = { exports: {} as ReturnType<typeof seedTables> };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  new Function('module', 'exports', 'require', outputText)(module, module.exports, (id: string) => (id.startsWith('.') ? require(path.resolve(path.dirname(file), id)) : require(id)));
  return module.exports;
}

export async function setUpRealRules(): Promise<void> {
  const tables = seedTables();
  await RolePermissionModel.deleteMany({});
  await StatusTransitionModel.deleteMany({});
  await RolePermissionModel.insertMany(tables.PERMISSIONS);
  await StatusTransitionModel.insertMany([...tables.STATUS_TRANSITIONS, ...tables.SERVICE_REQUEST_TRANSITIONS, ...tables.FINANCE_TRANSITIONS]);
  await loadPermissionCache();
  await loadStatusEngineCache();
}

export const PINCODE = '201301';
export const HOME = { lat: 28.57, lng: 77.32 };
export const address = { line1: '12 Test Street', city: 'Noida', state: 'Uttar Pradesh', pinCode: PINCODE, country: 'India' };

export interface World {
  branch: Awaited<ReturnType<typeof setUpBranch>>['branch'];
  subBranch: Awaited<ReturnType<typeof setUpBranch>>['subBranch'];
  otherBranch: Awaited<ReturnType<typeof setUpBranch>>['branch'];
  /** Home appliances, needs the skill AC_SERVICE. */
  ac: InstanceType<typeof ServiceModel>;
  /** Pest control, needs TERMITE with a checked certificate. */
  termite: InstanceType<typeof ServiceModel>;
  customer: InstanceType<typeof CustomerModel>;
  customerUser: Awaited<ReturnType<typeof signedIn>>;
  admin: Awaited<ReturnType<typeof signedIn>>;
  manager: Awaited<ReturnType<typeof signedIn>>;
  otherManager: Awaited<ReturnType<typeof signedIn>>;
}

/** Empties the database and builds everything a job needs. Rights and matrix stay: they never change. */
export async function setUpWorld(): Promise<World> {
  const keep = [RolePermissionModel.collection.name, StatusTransitionModel.collection.name];
  for (const [name, collection] of Object.entries(mongoose.connection.collections)) if (!keep.includes(name)) await collection.deleteMany({});
  await setUpSkills();
  const { branch, subBranch } = await setUpBranch();
  const { branch: otherBranch } = await setUpBranch('Pune', 'PUN');
  const [appliances, pest] = await MasterModel.create([
    { masterType: 'SERVICE_CATEGORY', key: 'AC_REPAIR_SERVICE', label: 'AC Repair', meta: { businessCategory: 'HOME_APPLIANCES' } },
    { masterType: 'SERVICE_CATEGORY', key: 'PEST_CONTROL', label: 'Pest Control', meta: { businessCategory: 'PEST_CONTROL' } },
  ]);
  await BranchModel.updateMany({}, { $set: { serviceCategoryIds: [appliances._id, pest._id], 'registeredAddress.state': 'Uttar Pradesh' } });
  const ac = await ServiceModel.create({ name: 'AC service', categoryId: appliances._id, active: true, requiredSkills: ['AC_SERVICE'], pricing: { basePrice: 499 } });
  const termite = await ServiceModel.create({ name: 'Termite treatment', categoryId: pest._id, active: true, requiredSkills: ['TERMITE'], pricing: { basePrice: 1999 } });
  const customerUser = await signedIn('CUSTOMER');
  const customer = await CustomerModel.create({ name: 'Test Customer', userId: customerUser.id, contacts: [{ mobile: customerUser.user.mobile, isPrimary: true }] });
  return {
    branch, subBranch, otherBranch, ac, termite, customer, customerUser,
    admin: await signedIn('SUPER_ADMIN'),
    manager: await signedIn('BRANCH_MANAGER', { branchId: branch.id }),
    otherManager: await signedIn('BRANCH_MANAGER', { branchId: otherBranch.id }),
  };
}

export const payload = (person: Awaited<ReturnType<typeof signedIn>>): AccessTokenPayload => ({
  sub: person.id, role: person.user.role, branchId: person.user.branchId ? String(person.user.branchId) : undefined, vendorId: person.user.vendorId ? String(person.user.vendorId) : undefined,
});

/** Does appliance work, knows ACs, works in the test PIN code, checked by the office. */
export const AC_PERSON: Partial<PartnerProfile> = { businessCategories: ['HOME_APPLIANCES'], skillKeys: ['AC_SERVICE'], preferredPincodes: [PINCODE], confirmedAt: new Date('2026-01-01') };
export const termitePerson = (expiresAt?: Date, status: 'VERIFIED' | 'PENDING' = 'VERIFIED'): Partial<PartnerProfile> => ({
  businessCategories: ['PEST_CONTROL'], skillKeys: ['TERMITE'], preferredPincodes: [PINCODE], confirmedAt: new Date('2026-01-01'),
  certificates: [{ skillKey: 'TERMITE', name: 'Pest control licence', status, ...(expiresAt ? { expiresAt } : {}) }],
});

export async function makeEmployee(world: World, name: string, profile: Partial<PartnerProfile> | null = AC_PERSON, more: Record<string, unknown> = {}) {
  const branchId = more.branchId ?? world.branch.id;
  const person = await signedIn('TECHNICIAN', { name, branchId });
  const employee = await EmployeeModel.create({ userId: person.id, branchId, ...(profile ? { partnerProfile: profile } : {}), ...more });
  // As after signing in: the login puts the employee record into the token.
  const header = { Authorization: `Bearer ${signAccessToken({ sub: person.id, role: 'TECHNICIAN', branchId: String(branchId), employeeId: employee.id })}` };
  return { ...person, header, employee, employeeId: employee.id as string };
}

export async function makeCompany(name: string, profile: Partial<PartnerProfile> | null = AC_PERSON, more: Record<string, unknown> = {}) {
  const vendor = await VendorModel.create({ companyName: name, serviceAreas: { pinCodes: [PINCODE] }, ...(profile ? { partnerProfile: profile } : {}), ...more });
  const owner = await signedIn('VENDOR_OWNER', { name: `${name} owner`, vendorId: vendor.id });
  return { vendor, vendorId: vendor.id as string, owner };
}

export async function makeCompanyTechnician(vendorId: string, name: string, profile: Partial<PartnerProfile> | null = AC_PERSON) {
  const person = await signedIn('VENDOR_TECHNICIAN', { name, vendorId });
  await VendorTechnicianModel.create({ userId: person.id, vendorId, ...(profile ? { partnerProfile: profile } : {}) });
  return person;
}

let number = 0;
/** A job as it is right after booking, with its branch known; pass `more` for any other moment. */
export const makeJob = (world: World, more: Record<string, unknown> = {}) => ServiceRequestModel.create({
  number: `TJ-${++number}`, customerId: world.customer._id, serviceId: world.ac._id, branchId: world.branch._id, addressSnapshot: address,
  status: 'ASSIGNED_TO_BRANCH', source: 'CUSTOMER_APP', createdBy: world.admin.id, ...more,
});

/** Automatic assignment as after the first start: on, open round the clock, so a test can run at any hour. */
export const setDispatch = (more: Partial<DispatchSettings> = {}, enabledAt = new Date(Date.now() - 60_000)) => DispatchSettingsModel.findOneAndUpdate({ key: 'default' },
  { $set: { ...DEFAULT_DISPATCH_SETTINGS, version: 1, workingHours: { enabled: false, start: '08:00', end: '21:00', days: [] }, enabledAt, ...more } }, { upsert: true, new: true });

export const later = (minutes: number, from = new Date()) => new Date(from.getTime() + minutes * 60_000);
export const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);
export const objectId = (id: string) => new Types.ObjectId(id);
