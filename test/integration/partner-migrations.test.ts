import { partnerMigrations } from '../../src/migrations/partners.migrations';
import { permissionMigrations } from '../../src/migrations/permissions.migrations';
import { runMigrations } from '../../src/migrations/runner';
import { SessionModel } from '../../src/modules/auth/sessions.model';
import { ServiceModel } from '../../src/modules/catalog/catalog.model';
import { MasterModel } from '../../src/modules/config/master.model';
import { RolePermissionModel } from '../../src/modules/config/rolePermissions.model';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { UserModel } from '../../src/modules/users/users.model';
import { VendorSignupModel } from '../../src/modules/vendor-app/vendorApp.model';
import { VendorModel, VendorTechnicianModel } from '../../src/modules/vendors/vendors.model';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';
import { newId, setUpBranch } from '../setup/partners';

const all = [...permissionMigrations, ...partnerMigrations];
const run = async (slug: string) => (await all.find((m) => m.id === `2026-12-31-${slug}`)!.up()) as Record<string, never>;

describe('Partner data migrations', () => {
  jest.setTimeout(120000);
  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const login = (role: string, mobile: string, more: object = {}) => UserModel.create({ name: `${role} person`, mobile, passwordHash: 'x', role, status: 'ACTIVE', ...more });

  it('runs on an empty database, and a second time without changing anything', async () => {
    const first = await runMigrations(all);
    expect(first.failed).toEqual([]);
    expect(first.done).toHaveLength(all.length);
    const masters = await MasterModel.countDocuments();
    expect(await MasterModel.countDocuments({ masterType: 'BUSINESS_CATEGORY' })).toBeGreaterThanOrEqual(6);
    expect(await runMigrations(all)).toEqual({ done: [], failed: [] });
    // Even when the record of the first run is lost.
    for (const migration of all) await migration.up();
    expect(await MasterModel.countDocuments()).toBe(masters);
  });

  it('keeps what the office changed: names, links and scopes', async () => {
    await MasterModel.create({ masterType: 'BUSINESS_CATEGORY', key: 'PEST_CONTROL', label: 'Our pest team', active: false });
    await MasterModel.create({ masterType: 'SERVICE_CATEGORY', key: 'AC_SERVICES', label: 'AC', meta: { businessCategory: 'HOME_REPAIR' } });
    await RolePermissionModel.create({ role: 'ADMIN', module: 'vendors', action: 'approveBank', dataScope: 'BRANCH' });
    await runMigrations(all);
    expect(await MasterModel.findOne({ key: 'PEST_CONTROL', masterType: 'BUSINESS_CATEGORY' }).lean()).toMatchObject({ label: 'Our pest team', active: false });
    expect(await MasterModel.findOne({ key: 'AC_SERVICES' }).lean()).toMatchObject({ meta: { businessCategory: 'HOME_REPAIR' } });
    expect(await RolePermissionModel.findOne({ role: 'ADMIN', action: 'approveBank' }).lean()).toMatchObject({ dataScope: 'BRANCH' });
    expect(await RolePermissionModel.countDocuments({ role: /^VENDOR/, action: { $in: ['approveBank', 'approvePayout', 'markPayoutPaid'] } })).toBe(0);
  });

  it('saves mobiles as 10 digits and reports two logins on one number without merging them', async () => {
    const employee = await login('TECHNICIAN', '+91 98111 00001');
    const typed = await login('CUSTOMER', '098111-00002');
    const kept = await login('CUSTOMER', '9811100003');
    const clash = await login('TECHNICIAN', '+919811100003');
    await login('ADMIN', '0120-4567890');
    const vendor = await VendorModel.create({ companyName: 'V', contactPersons: [{ name: 'A', mobile: '+91 98111 00009' }, { name: 'Desk', mobile: '0120 4567890' }] });
    expect(await run('ten-digit-mobiles')).toEqual({ changed: 2, vendorContacts: 1, notAMobile: 1, conflicts: [{ userId: clash.id, sameNumberAs: kept.id }] });
    expect((await UserModel.findById(employee.id).lean())!.mobile).toBe('9811100001');
    expect((await UserModel.findById(typed.id).lean())!.mobile).toBe('9811100002');
    expect((await UserModel.findById(clash.id).lean())!.mobile).toBe('+919811100003');
    expect((await VendorModel.findById(vendor.id).lean())!.contactPersons.map((c) => c.mobile)).toEqual(['9811100009', '0120 4567890']);
    expect(await run('ten-digit-mobiles')).toMatchObject({ changed: 0, vendorContacts: 0 });
    expect(await UserModel.countDocuments()).toBe(5);
  });

  it('gives employees and technicians with a customer login the right one, and keeps their customer session', async () => {
    const { branch } = await setUpBranch();
    const asCustomer = await login('CUSTOMER', '9811100001');
    await EmployeeModel.create({ userId: asCustomer._id, branchId: branch._id });
    const session = await SessionModel.create({ userId: asCustomer._id, refreshTokenHash: 'x', expiresAt: new Date(Date.now() + 1e6) });
    const vendor = await VendorModel.create({ companyName: 'V' });
    const teamless = await login('VENDOR_TECHNICIAN', '9811100002', { vendorId: vendor._id });
    const customerTech = await login('CUSTOMER', '9811100003');
    await VendorTechnicianModel.create({ userId: customerTech._id, vendorId: vendor._id });
    await login('TECHNICIAN', '9811100004');
    const plain = await login('CUSTOMER', '9811100005');

    expect(await run('partner-logins')).toEqual({ employees: 1, technicians: 1, teamEntries: 1, fieldLoginsWithoutEmployeeRecord: 1, problems: [] });
    expect(await UserModel.findById(asCustomer.id).lean()).toMatchObject({ role: 'TECHNICIAN', branchId: branch._id });
    expect((await SessionModel.findById(session.id).lean())!.persona).toBe('CUSTOMER');
    expect(await UserModel.findById(customerTech.id).lean()).toMatchObject({ role: 'VENDOR_TECHNICIAN', vendorId: vendor._id });
    expect(await VendorTechnicianModel.findOne({ userId: teamless._id }).lean()).toMatchObject({ vendorId: vendor._id, active: true });
    expect((await UserModel.findById(plain.id).lean())!.role).toBe('CUSTOMER');
    expect(await run('partner-logins')).toMatchObject({ employees: 0, technicians: 0, teamEntries: 0 });
  });

  it('derives first profiles and marks them as not confirmed', async () => {
    await runMigrations(all.slice(0, 4));
    const skill = (await MasterModel.findOne({ masterType: 'SKILL', 'meta.businessCategories': 'HOME_APPLIANCES' }).lean())!;
    const pest = await MasterModel.create({ masterType: 'SERVICE_CATEGORY', key: 'PEST_CONTROL', label: 'Pest control', meta: { businessCategory: 'PEST_CONTROL' } });
    const service = await ServiceModel.create({ name: 'Termite', slug: 'termite', code: 'T1', categoryId: pest._id, basePrice: 1 } as never);
    const vendor = await VendorModel.create({ companyName: 'V', servicesOffered: [service._id], skills: [skill.label, 'Something else'], serviceAreas: { pinCodes: ['201301', 'abc'] } });
    const technician = await VendorTechnicianModel.create({ userId: newId(), vendorId: vendor._id, skills: ['Unknown word'] });
    const { branch } = await setUpBranch();
    const off = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, available: day !== 0 }));
    const employee = await EmployeeModel.create({ userId: newId(), branchId: branch._id, skills: [skill.key], availability: off });
    const byJobs = await EmployeeModel.create({ userId: newId(), branchId: branch._id });
    await ServiceRequestModel.create({ number: 'S1', customerId: newId(), serviceId: service._id, source: 'ADMIN', createdBy: newId(), addressSnapshot: { line1: 'A', city: 'N', state: 'UP', pinCode: '201301' }, status: 'CLOSED', assigneeType: 'EMPLOYEE', assigneeId: byJobs._id });
    const blank = await EmployeeModel.create({ userId: newId(), branchId: branch._id });
    const own = await EmployeeModel.create({ userId: newId(), branchId: branch._id, skills: [skill.key], partnerProfile: { businessCategories: ['HIGLOW'], confirmedAt: new Date() } });

    expect(await run('partner-profiles')).toEqual({ vendors: 1, technicians: 1, employees: 2, nothingKnown: 1 });
    const saved = (await VendorModel.findById(vendor.id).lean())!;
    expect(saved.partnerProfile).toMatchObject({ skillKeys: [skill.key], preferredPincodes: ['201301'] });
    expect([...saved.partnerProfile!.businessCategories].sort()).toEqual(['HOME_APPLIANCES', 'PEST_CONTROL']);
    expect(saved.partnerProfile!.confirmedAt).toBeUndefined();
    // The older fields stay as they were.
    expect(saved.skills).toEqual([skill.label, 'Something else']);
    expect((await VendorTechnicianModel.findById(technician.id).lean())!.partnerProfile!.businessCategories.sort()).toEqual(['HOME_APPLIANCES', 'PEST_CONTROL']);
    expect((await EmployeeModel.findById(employee.id).lean())!.partnerProfile).toMatchObject({ skillKeys: [skill.key], workingDays: [1, 2, 3, 4, 5, 6] });
    expect((await EmployeeModel.findById(byJobs.id).lean())!.partnerProfile!.businessCategories).toEqual(['PEST_CONTROL']);
    expect((await EmployeeModel.findById(blank.id).lean())!.partnerProfile).toBeUndefined();
    expect((await EmployeeModel.findById(own.id).lean())!.partnerProfile!.businessCategories).toEqual(['HIGLOW']);
    expect(await run('partner-profiles')).toEqual({ vendors: 0, technicians: 0, employees: 0, nothingKnown: 1 });
  });

  it('encrypts the PAN of older applications', async () => {
    const { insertedId } = await VendorSignupModel.collection.insertOne({ companyName: 'Old', contactName: 'O', mobile: '9811100001', city: 'X', pan: 'ABCDE1234F', status: 'PENDING' });
    expect(await run('application-pans')).toEqual({ sealed: 1 });
    const raw = await VendorSignupModel.collection.findOne({ _id: insertedId });
    expect(JSON.stringify(raw)).not.toContain('ABCDE1234F');
    expect(raw!.identity.panMasked).toBe('ABCxxxxx4F');
    expect(await run('application-pans')).toEqual({ sealed: 0 });
  });
});
