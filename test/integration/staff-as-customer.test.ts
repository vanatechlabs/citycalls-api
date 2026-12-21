import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../src/app';
import { UserModel } from '../../src/modules/users/users.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { OtpModel } from '../../src/modules/auth/otp.model';
import { RolePermissionModel } from '../../src/modules/config/rolePermissions.model';
import { loadPermissionCache } from '../../src/lib/permissionCache';
import { clearUserAccessCache } from '../../src/lib/userAccess';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));

// A team member's own number is also a customer number: signing in from the
// customer app gives a customer session (lib/customerPersona) — own Customer
// record and checkout — with none of the staff role's powers.
describe('Staff numbers in the customer app', () => {
  jest.setTimeout(120000);
  let db: MongoMemoryServer;
  const app = createApp();
  const staffId = new Types.ObjectId();
  const mobile = '9000000777';

  beforeAll(async () => {
    db = await MongoMemoryServer.create();
    await mongoose.connect(db.getUri());
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });

  beforeEach(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
    clearUserAccessCache(staffId.toString());
    await UserModel.create({
      _id: staffId,
      name: 'Ravi Technician',
      mobile,
      passwordHash: 'unused',
      role: 'BRANCH_MANAGER',
      branchId: new Types.ObjectId(),
      menuAccess: ['dashboard'],
    });
    await RolePermissionModel.create([
      { role: 'BRANCH_MANAGER', module: 'customers', action: 'view', dataScope: 'ALL' },
      { role: 'CUSTOMER', module: 'serviceRequests', action: 'create', dataScope: 'OWN' },
    ]);
    await loadPermissionCache();
  });

  async function otpLogin(app_?: 'customer') {
    await OtpModel.create({
      mobile,
      purpose: 'LOGIN',
      otpHash: crypto.createHash('sha256').update('123456').digest('hex'),
      expiresAt: new Date(Date.now() + 60_000),
    });
    return request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456', ...(app_ ? { app: app_ } : {}) });
  }

  it('signs a staff number in to the customer app as a plain customer', async () => {
    const res = await otpLogin('customer');
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ id: staffId.toString(), role: 'CUSTOMER', persona: 'CUSTOMER' });
    expect(res.body.data.user.branchId).toBeUndefined();

    const claims = jwt.decode(res.body.data.accessToken) as Record<string, unknown>;
    expect(claims).toMatchObject({ sub: staffId.toString(), role: 'CUSTOMER', persona: 'CUSTOMER' });
    expect(claims.branchId).toBeUndefined();
    expect(claims.employeeId).toBeUndefined();

    // The staff account itself is untouched.
    expect((await UserModel.findById(staffId).lean())?.role).toBe('BRANCH_MANAGER');
  });

  it('gives the customer session its own Customer record and none of the staff powers', async () => {
    const login = await otpLogin('customer');
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };

    const me = await request(app).get('/api/v1/auth/me').set(auth);
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ role: 'CUSTOMER', persona: 'CUSTOMER', mobile });
    expect(me.body.data.branchId).toBeUndefined();
    expect(me.body.data.menuAccess).toBeUndefined();
    expect(me.body.data.permissions.customers).toBeUndefined();
    expect(me.body.data.permissions.serviceRequests).toEqual({ create: 'OWN' });

    const own = await request(app).get('/api/v1/customers/me').set(auth);
    expect(own.status).toBe(200);
    const customer = await CustomerModel.findOne({ userId: staffId }).lean();
    expect(customer?.contacts[0]?.mobile).toBe(mobile);
    expect(own.body.data._id).toBe(customer?._id.toString());

    // Staff-only list: allowed for the staff role, not for its customer session.
    expect((await request(app).get('/api/v1/customers').set(auth)).status).toBe(403);
  });

  it('keeps the customer session a customer across token refresh', async () => {
    const login = await otpLogin('customer');
    const refreshed = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: login.body.data.refreshToken });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.user.role).toBe('CUSTOMER');
    const claims = jwt.decode(refreshed.body.data.accessToken) as Record<string, unknown>;
    expect(claims).toMatchObject({ role: 'CUSTOMER', persona: 'CUSTOMER' });
  });

  it('leaves admin and field app sign-ins on the staff role', async () => {
    const login = await otpLogin();
    expect(login.status).toBe(200);
    expect(login.body.data.user.role).toBe('BRANCH_MANAGER');
    const claims = jwt.decode(login.body.data.accessToken) as Record<string, unknown>;
    expect(claims.persona).toBeUndefined();

    const list = await request(app).get('/api/v1/customers').set({ Authorization: `Bearer ${login.body.data.accessToken}` });
    expect(list.status).toBe(200);
  });

  it('signs the customer app out of its own devices only', async () => {
    const work = await otpLogin();
    const phone = await otpLogin('customer');
    const auth = { Authorization: `Bearer ${phone.body.data.accessToken}` };

    const sessions = await request(app).get('/api/v1/auth/sessions').set(auth);
    expect(sessions.body.data).toHaveLength(1);
    expect(sessions.body.data[0].persona).toBe('CUSTOMER');

    expect((await request(app).post('/api/v1/auth/sessions/revoke-all').set(auth)).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/refresh').send({ refreshToken: phone.body.data.refreshToken })).status).toBe(401);
    // The admin / field app session keeps working.
    expect((await request(app).post('/api/v1/auth/refresh').send({ refreshToken: work.body.data.refreshToken })).status).toBe(200);
  });

  it('treats an existing customer the same with or without the app flag', async () => {
    await UserModel.updateOne({ _id: staffId }, { role: 'CUSTOMER', $unset: { branchId: 1, menuAccess: 1 } });
    clearUserAccessCache(staffId.toString());
    const login = await otpLogin('customer');
    expect(login.body.data.user.role).toBe('CUSTOMER');
    expect(login.body.data.user.persona).toBeUndefined();
  });
});
