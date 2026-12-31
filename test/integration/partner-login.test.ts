import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { trigger } from '../../src/lib/notifications';
import { ActivityLogModel } from '../../src/modules/audit/activityLog.model';
import { SessionModel } from '../../src/modules/auth/sessions.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { TeamModel } from '../../src/modules/organization/organization.model';
import { notifyPartner } from '../../src/modules/partner-notifications/partnerNotifications';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { UserModel } from '../../src/modules/users/users.model';
import { VendorSignupModel } from '../../src/modules/vendor-app/vendorApp.model';
import { VendorModel, VendorTechnicianModel } from '../../src/modules/vendors/vendors.model';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';
import { giveOtp, newId, setUpBranch, setUpRights, setUpSkills, signedIn } from '../setup/partners';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/modules/partner-notifications/partnerNotifications', () => ({
  ...jest.requireActual('../../src/modules/partner-notifications/partnerNotifications'),
  notifyPartner: jest.fn(async () => undefined),
}));

// The user's first request: an employee made in the admin panel, new or
// existing, signs in to the Vendor app.
describe('Signing in to the Vendor app', () => {
  jest.setTimeout(120000);
  const app = createApp();
  let admin: Awaited<ReturnType<typeof signedIn>>;
  let place: Awaited<ReturnType<typeof setUpBranch>>;

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    (trigger as jest.Mock).mockClear();
    (notifyPartner as jest.Mock).mockClear();
    await setUpRights();
    await setUpSkills();
    admin = await signedIn('ADMIN');
    place = await setUpBranch();
  });

  const addEmployee = (body: Record<string, unknown>, as = admin) => request(app).post('/api/v1/employees').set(as.header).send({ branchId: place.branch.id, ...body });
  const codeOf = (res: request.Response) => res.body.errors?.[0]?.code;

  /** The whole way: ask for a code, read it from the message, send it back. */
  async function signIn(mobile: string, as: 'vendor' | 'customer' | 'released app' = 'vendor') {
    const extra = as === 'released app' ? {} : { app: as };
    (trigger as jest.Mock).mockClear();
    const asked = await request(app).post('/api/v1/auth/otp/request').send({ mobile, ...extra });
    if (asked.status !== 200) return asked;
    const otp = (trigger as jest.Mock).mock.calls.find((c) => c[0] === 'OTP_LOGIN')[1].variables.otp as string;
    return request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp, ...extra });
  }

  it.each([
    ['+91 98765 43210', '9876543210'],
    ['098765 43210', '+919876543210'],
    ['98765-43210', '09876543210'],
    ['919876543210', '98765 43210'],
  ])('an employee added as "%s" signs in by typing "%s"', async (typedByOffice, typedOnPhone) => {
    const added = await addEmployee({ name: 'Ravi Kumar', mobile: typedByOffice, email: 'ravi@example.com' });
    expect(added.status).toBe(201);
    expect(added.body.data.vendorApp).toEqual({ canSignIn: true });
    expect(await UserModel.countDocuments({ mobile: '9876543210', role: 'TECHNICIAN' })).toBe(1);

    const signed = await signIn(typedOnPhone);
    expect(signed.status).toBe(200);
    expect(signed.body.data.user).toMatchObject({ name: 'Ravi Kumar', role: 'TECHNICIAN', branchId: place.branch.id });
    const me = await request(app).get('/api/v1/employees/me').set('Authorization', `Bearer ${signed.body.data.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data._id).toBe(added.body.data._id);
    expect(notifyPartner).toHaveBeenCalledTimes(1);
    expect((notifyPartner as jest.Mock).mock.calls[0][0]).toMatchObject({ event: 'PARTNER_ACCOUNT_ACTIVATED', mobile: '9876543210' });
  });

  it.each(['+91 90000 11111', '09000011111', '9000011111', '90000 11111'])('an employee from before this change, saved as "%s", signs in with the new and the released app', async (savedAs) => {
    const user = await UserModel.create({ name: 'Old Hand', mobile: savedAs, passwordHash: 'x', role: 'TECHNICIAN' });
    await EmployeeModel.create({ userId: user._id, branchId: place.branch._id });
    // An earlier try from the released app had made a customer for the plain number.
    if (savedAs !== '9000011111') await UserModel.create({ name: 'Customer', mobile: '9000011111', passwordHash: 'x', role: 'CUSTOMER' });
    for (const as of ['vendor', 'released app'] as const) {
      const signed = await signIn('9000011111', as);
      expect(signed.status).toBe(200);
      expect(signed.body.data.user).toMatchObject({ id: user.id, role: 'TECHNICIAN' });
    }
  });

  it('tells an unknown number it is not registered and never makes a customer of it', async () => {
    const asked = await signIn('9111111111');
    expect(asked.status).toBe(404);
    expect(codeOf(asked)).toBe('NOT_A_PARTNER');
    await giveOtp('9111111111');
    const verified = await request(app).post('/api/v1/auth/otp/verify').send({ mobile: '9111111111', otp: '123456', app: 'vendor' });
    expect(verified.status).toBe(404);
    expect(await UserModel.countDocuments({ mobile: '9111111111' })).toBe(0);
    // The customer app and the released apps still make the account on first sign-in.
    expect((await signIn('9111111111', 'released app')).body.data.user.role).toBe('CUSTOMER');
  });

  it('says what is wrong when a login is switched off, not linked or waiting for approval', async () => {
    const why = async (mobile: string) => { const res = await signIn(mobile); return [res.status, codeOf(res)]; };
    const person = (mobile: string, more: Record<string, unknown>) => UserModel.create({ name: 'P', mobile, passwordHash: 'x', role: 'TECHNICIAN', ...more });

    await person('9200000001', {});
    expect(await why('9200000001')).toEqual([403, 'NOT_LINKED']);
    const off = await person('9200000002', { status: 'INACTIVE' });
    await EmployeeModel.create({ userId: off._id, branchId: place.branch._id });
    expect(await why('9200000002')).toEqual([403, 'ACCOUNT_INACTIVE']);
    const left = await person('9200000003', {});
    await EmployeeModel.create({ userId: left._id, branchId: place.branch._id, active: false });
    expect(await why('9200000003')).toEqual([403, 'ACCOUNT_INACTIVE']);
    await person('9200000004', { role: 'ACCOUNTANT' });
    expect(await why('9200000004')).toEqual([404, 'NOT_A_PARTNER']);

    const vendor = await VendorModel.create({ companyName: 'Cool Fix' });
    await person('9200000005', { role: 'VENDOR_OWNER' });
    expect(await why('9200000005')).toEqual([403, 'NOT_LINKED']);
    const tech = await person('9200000006', { role: 'VENDOR_TECHNICIAN', vendorId: vendor._id });
    await VendorTechnicianModel.create({ userId: tech._id, vendorId: vendor._id, active: false });
    expect(await why('9200000006')).toEqual([403, 'ACCOUNT_INACTIVE']);
    await person('9200000007', { role: 'VENDOR_OWNER', vendorId: vendor._id });
    expect(await why('9200000007')).toEqual([200, undefined]);

    const request_ = { contactName: 'A', city: 'Noida', companyName: 'A Works' };
    await VendorSignupModel.create({ ...request_, mobile: '9200000008' });
    expect(await why('9200000008')).toEqual([403, 'APPLICATION_PENDING']);
    await VendorSignupModel.create({ ...request_, mobile: '9200000009', documentsRequest: { note: 'PAN copy', documents: ['PAN'], at: new Date(), count: 1 } });
    expect(await why('9200000009')).toEqual([403, 'APPLICATION_DOCUMENTS_REQUIRED']);
    await VendorSignupModel.create({ ...request_, mobile: '9200000010', status: 'REJECTED' });
    expect(await why('9200000010')).toEqual([403, 'APPLICATION_REJECTED']);
  });

  it('makes a customer an employee without losing their bookings or their customer app', async () => {
    const before = await signIn('9300000001', 'customer');
    const userId = before.body.data.user.id as string;
    const customer = await CustomerModel.create({ userId, name: 'Meena', type: 'INDIVIDUAL', contacts: [{ name: 'Meena', mobile: '9300000001', isPrimary: true }] });

    const added = await addEmployee({ name: 'Meena Devi', mobile: '+91 93000 00001' });
    expect(added.status).toBe(201);
    expect(added.body.data.userId._id).toBe(userId);
    expect(await UserModel.countDocuments({ mobile: /9300000001/ })).toBe(1);
    expect((await signIn('9300000001')).body.data.user).toMatchObject({ id: userId, role: 'TECHNICIAN' });

    // The phone that was signed in as a customer stays a customer, with the same record.
    const refreshed = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: before.body.data.refreshToken });
    expect(refreshed.body.data.user.role).toBe('CUSTOMER');
    const own = await request(app).get('/api/v1/customers/me').set('Authorization', `Bearer ${refreshed.body.data.accessToken}`);
    expect(own.body.data._id).toBe(customer.id);
  });

  it('refuses a number that belongs to other staff, and adds nobody twice', async () => {
    const manager = await signedIn('BRANCH_MANAGER', { mobile: '9400000001', name: 'Sunita Manager', branchId: place.branch.id });
    const taken = await addEmployee({ name: 'Someone', mobile: '094000 00001' });
    expect(taken.status).toBe(409);
    expect(codeOf(taken)).toBe('MOBILE_IN_USE');
    expect(taken.body.message).toContain('Sunita Manager');
    expect((await UserModel.findById(manager.id))!.role).toBe('BRANCH_MANAGER');

    const both = await Promise.all([addEmployee({ name: 'Twice', mobile: '9400000002' }), addEmployee({ name: 'Twice', mobile: '+919400000002' })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await addEmployee({ name: 'Twice', mobile: '9400000002' })).status).toBe(409);
    expect(await UserModel.countDocuments({ mobile: '9400000002' })).toBe(1);
    expect(await EmployeeModel.countDocuments()).toBe(1);
  });

  it('leaves nothing behind when a part of the creation fails', async () => {
    const profile = { businessCategories: ['HOME_APPLIANCES'], skillKeys: ['AC_SERVICE'], certificates: [{ name: 'AC course', skillKey: 'AC_SERVICE', fileId: newId() }] };
    const body = { teamId: place.team.id, partnerProfile: profile };
    const failed = await addEmployee({ name: 'Half Done', mobile: '9500000001', ...body });
    expect(failed.status).toBe(422);
    expect(codeOf(failed)).toBe('FILE_NOT_YOURS');
    expect(await UserModel.countDocuments({ mobile: '9500000001' })).toBe(0);

    const customer = await UserModel.create({ name: 'Customer', mobile: '9500000002', passwordHash: 'x', role: 'CUSTOMER' });
    expect((await addEmployee({ name: 'Half Done', mobile: '9500000002', ...body })).status).toBe(422);
    const after = (await UserModel.findById(customer._id).lean())!;
    expect(after).toMatchObject({ name: 'Customer', role: 'CUSTOMER' });
    expect(after.branchId).toBeUndefined();
    expect(await EmployeeModel.countDocuments()).toBe(0);
    expect((await TeamModel.findById(place.team._id).lean())!.memberIds).toEqual([]);
    expect(notifyPartner).not.toHaveBeenCalled();
  });

  it('still links a login that exists, turning a customer login into a technician', async () => {
    const technician = await UserModel.create({ name: 'Staff Page', mobile: '9600000001', passwordHash: 'x', role: 'TECHNICIAN' });
    const linked = await addEmployee({ userId: technician.id, skills: ['Fridge'], certifications: [], dailyCapacity: 4 });
    expect(linked.status).toBe(201);
    expect(linked.body.data).toMatchObject({ dailyCapacity: 4, skills: ['Refrigerator repair'], vendorApp: { canSignIn: true } });
    expect(linked.body.data.partnerProfile).toMatchObject({ skillKeys: ['FRIDGE_REPAIR'], businessCategories: ['HOME_APPLIANCES'] });
    expect(linked.body.data.partnerProfile.confirmedAt).toBeUndefined();

    const customer = await UserModel.create({ name: 'Wrong Role', mobile: '+91 9600000002', passwordHash: 'x', role: 'CUSTOMER' });
    expect((await addEmployee({ userId: customer.id })).status).toBe(201);
    expect((await signIn('9600000002')).body.data.user).toMatchObject({ id: customer.id, role: 'TECHNICIAN' });

    const office = await UserModel.create({ name: 'Lead', mobile: '9600000003', passwordHash: 'x', role: 'TEAM_LEAD' });
    const lead = await addEmployee({ userId: office.id });
    expect(lead.body.data.vendorApp).toMatchObject({ canSignIn: false, code: 'NOT_A_PARTNER' });
    expect((await UserModel.findById(office._id))!.role).toBe('TEAM_LEAD');
    const owner = await UserModel.create({ name: 'Owner', mobile: '9600000004', passwordHash: 'x', role: 'VENDOR_OWNER' });
    expect(codeOf(await addEmployee({ userId: owner.id }))).toBe('VENDOR_LOGIN');
  });

  it('saves a login made in Staff & Team Members with 10 digits, once', async () => {
    const create = (mobile: string) => request(app).post('/api/v1/users').set(admin.header).send({ name: 'New Staff', mobile, password: 'longenough1', role: 'TECHNICIAN' });
    expect((await create('+91 97000 00001')).body.data.mobile).toBe('9700000001');
    expect((await create('09700000001')).status).toBe(409);
    expect((await create('12345 67890')).status).toBe(422);
  });

  it('keeps ID details masked and never stores a full Aadhaar', async () => {
    const full = await addEmployee({ name: 'Id Person', mobile: '9800000001', identity: { aadhaarLast4: '123412341234' } });
    expect(full.status).toBe(422);
    const added = await addEmployee({
      name: 'Id Person', mobile: '9800000001', exactAddress: '12 Main Road, Sector 5', pincode: '201301', city: 'Noida', state: 'Uttar Pradesh',
      identity: { panNumber: 'abcde1234f', aadhaarLast4: '1234', aadhaarNumber: '999988887777' },
    });
    expect(added.status).toBe(201);
    expect(added.body.data.identity).toMatchObject({ panMasked: 'ABCxxxxx4F', aadhaarLast4: '1234', panFileId: null, aadhaarFileId: null, drivingLicence: null });
    const everywhere = JSON.stringify([
      await EmployeeModel.find().select('+identity +identity.panSealed').lean(), await UserModel.find().lean(), await ActivityLogModel.find().lean(), added.body,
    ]);
    expect(everywhere).not.toContain('999988887777');
    expect(everywhere).not.toContain('ABCDE1234F');

    const list = await request(app).get('/api/v1/employees?q=Id Per').set(admin.header).expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].identity).toBeUndefined();
    expect(list.body.data[0].exactAddress).toBeUndefined();
    // Sending the masked number back changes nothing.
    await request(app).patch(`/api/v1/employees/${added.body.data._id}`).set(admin.header).send({ identity: { panNumber: 'ABCxxxxx4F', aadhaarLast4: '9999' } }).expect(200)
      .expect((res) => expect(res.body.data.identity).toMatchObject({ panMasked: 'ABCxxxxx4F', aadhaarLast4: '9999' }));
  });

  it('lets a branch manager work only in their own branch, and nobody change their own record', async () => {
    const other = await setUpBranch('Delhi', 'DEL');
    const manager = await signedIn('BRANCH_MANAGER', { branchId: place.branch.id });
    expect((await addEmployee({ name: 'Other Branch', mobile: '9810000001', branchId: other.branch.id }, manager)).status).toBe(403);
    const mine = await addEmployee({ name: 'My Branch', mobile: '9810000001' }, manager);
    expect(mine.status).toBe(201);
    const theirs = await addEmployee({ name: 'Their Branch', mobile: '9810000002', branchId: other.branch.id });
    const open = (id: string, as: { header: object }) => request(app).get(`/api/v1/employees/${id}`).set(as.header as never);
    const change = (id: string, body: object, as: { header: object }) => request(app).patch(`/api/v1/employees/${id}`).set(as.header as never).send(body);
    expect((await open(theirs.body.data._id, manager)).status).toBe(404);
    expect((await change(theirs.body.data._id, { active: false }, manager)).status).toBe(404);
    expect((await change(mine.body.data._id, { branchId: other.branch.id }, manager)).status).toBe(403);

    const technician = { header: { Authorization: `Bearer ${(await signIn('9810000001')).body.data.accessToken}` } };
    expect((await open(mine.body.data._id, technician)).status).toBe(200);
    expect((await open(theirs.body.data._id, technician)).status).toBe(404);
    expect((await change(mine.body.data._id, { dailyCapacity: 50 }, technician)).status).toBe(403);
    expect((await request(app).patch('/api/v1/employees/me/availability').set(technician.header).send({ availability: [{ day: 0, available: false }] })).status).toBe(200);
  });

  it('changes the login with the record: number, branch and team, and signs out who is switched off', async () => {
    const other = await setUpBranch('Delhi', 'DEL');
    const added = await addEmployee({ name: 'Mover', mobile: '9820000001', subBranchId: place.subBranch.id, teamId: place.team.id, partnerProfile: { businessCategories: ['HOME_APPLIANCES'], skillKeys: ['AC_SERVICE'], workingDays: [1, 2, 3] } });
    const id = added.body.data._id as string;
    expect((await TeamModel.findById(place.team._id).lean())!.memberIds.map(String)).toEqual([added.body.data.userId._id]);
    expect(added.body.data.partnerProfile.confirmedAt).toBeTruthy();
    const change = (body: object) => request(app).patch(`/api/v1/employees/${id}`).set(admin.header).send(body);

    // A team of another branch is refused.
    expect((await change({ teamId: other.team.id })).status).toBe(422);
    await UserModel.create({ name: 'Taken', mobile: '9820000002', passwordHash: 'x', role: 'CUSTOMER' });
    expect(codeOf(await change({ mobile: '9820000002' }))).toBe('MOBILE_IN_USE');

    const moved = await change({ branchId: other.branch.id, mobile: '+91 98200 00003', name: 'Mover Two' });
    expect(moved.status).toBe(200);
    expect(moved.body.data).toMatchObject({ branchId: other.branch.id, userId: { name: 'Mover Two', mobile: '9820000003' } });
    expect(moved.body.data.teamId).toBeUndefined();
    expect(moved.body.data.partnerProfile.workingDays).toEqual([1, 2, 3]);
    const user = (await UserModel.findById(moved.body.data.userId._id).lean())!;
    expect(String(user.branchId)).toBe(other.branch.id);
    expect(user.subBranchId).toBeUndefined();
    expect((await TeamModel.findById(place.team._id).lean())!.memberIds).toEqual([]);

    const signed = await signIn('9820000003');
    await ServiceRequestModel.create({ number: 'SR-1', customerId: new Types.ObjectId(), serviceId: new Types.ObjectId(), source: 'ADMIN', createdBy: admin.id, addressSnapshot: { line1: 'A', city: 'Delhi', state: 'Delhi', pinCode: '110001' }, assigneeType: 'EMPLOYEE', assigneeId: id, status: 'ACCEPTED' });
    const off = await change({ active: false });
    expect(off.body.message).toContain('1 open job');
    expect(off.body.data.vendorApp).toMatchObject({ canSignIn: false, code: 'ACCOUNT_INACTIVE' });
    expect((await request(app).post('/api/v1/auth/refresh').send({ refreshToken: signed.body.data.refreshToken })).status).toBe(401);
    expect(await SessionModel.countDocuments({ userId: user._id, revokedAt: { $exists: false } })).toBe(0);

    // Its job history keeps the record from being deleted, and the record keeps its login.
    const boss = await signedIn('SUPER_ADMIN');
    expect((await request(app).delete(`/api/v1/employees/${id}`).set(boss.header)).status).toBe(409);
    expect((await request(app).delete(`/api/v1/users/${user._id}`).set(boss.header)).status).toBe(409);
  });

  it('lists the staff without the customers, and takes a search as plain text', async () => {
    await addEmployee({ name: 'Field Person', mobile: '9820000011' });
    await UserModel.create({ name: 'A Customer', mobile: '9820000012', passwordHash: 'x', role: 'CUSTOMER', status: 'ACTIVE' });
    const list = async (query: string) => {
      const res = await request(app).get(`/api/v1/users?limit=100&${query}`).set(admin.header);
      expect(res.status).toBe(200);
      return (res.body.data as { name: string }[]).map((u) => u.name);
    };
    expect(await list('')).toContain('A Customer');
    const staff = await list('staff=true');
    expect(staff).toContain('Field Person');
    expect(staff).not.toContain('A Customer');
    expect(await list('staff=true&q=(')).toEqual([]);
  });
});
