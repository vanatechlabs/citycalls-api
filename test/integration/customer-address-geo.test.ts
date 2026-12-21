import crypto from 'crypto';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../src/app';
import { UserModel } from '../../src/modules/users/users.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { OtpModel } from '../../src/modules/auth/otp.model';
import { clearUserAccessCache } from '../../src/lib/userAccess';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));

// The customer app's "use current location" sends the map pin as geo, so
// the landmark stays for the customer to type (it used to carry "Map: …").
describe('Customer address map pin', () => {
  jest.setTimeout(120000);
  let db: MongoMemoryServer;
  const app = createApp();
  const userId = new Types.ObjectId();
  const mobile = '9000000888';

  beforeAll(async () => {
    db = await MongoMemoryServer.create();
    await mongoose.connect(db.getUri());
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });

  beforeEach(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
    clearUserAccessCache(userId.toString());
    await UserModel.create({ _id: userId, name: 'Asha', mobile, passwordHash: 'unused', role: 'CUSTOMER' });
  });

  async function auth() {
    await OtpModel.create({
      mobile,
      purpose: 'LOGIN',
      otpHash: crypto.createHash('sha256').update('123456').digest('hex'),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const res = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456', app: 'customer' });
    expect(res.status).toBe(200);
    return { Authorization: `Bearer ${res.body.data.accessToken}` };
  }

  const address = { label: 'Home', line1: 'B-204', line2: 'Sector 62', city: 'Noida', state: 'Uttar Pradesh', pinCode: '201301' };

  it('saves the pin as geo and keeps the landmark the customer typed', async () => {
    const headers = await auth();
    const res = await request(app)
      .post('/api/v1/customers/me/addresses')
      .set(headers)
      .send({ ...address, landmark: 'Near City Hospital', geo: { lat: 28.6271, lng: 77.3727 } });
    expect(res.status).toBe(201);

    const saved = (await CustomerModel.findOne({ userId }).lean())!.addresses[0];
    expect(saved.landmark).toBe('Near City Hospital');
    expect(saved.geo).toMatchObject({ lat: 28.6271, lng: 77.3727 });
  });

  it('rejects a pin that is not on the map', async () => {
    const headers = await auth();
    const res = await request(app)
      .post('/api/v1/customers/me/addresses')
      .set(headers)
      .send({ ...address, geo: { lat: 128, lng: 77 } });
    expect(res.status).toBe(422);
  });

  it('clears an old "Map: …" landmark when the customer empties it', async () => {
    const headers = await auth();
    await request(app)
      .post('/api/v1/customers/me/addresses')
      .set(headers)
      .send({ ...address, landmark: 'Map: 28.62710, 77.37270' })
      .expect(201);
    const id = (await CustomerModel.findOne({ userId }).lean())!.addresses[0]._id!.toString();

    const res = await request(app)
      .patch(`/api/v1/customers/me/addresses/${id}`)
      .set(headers)
      .send({ ...address, landmark: '', geo: { lat: 28.6271, lng: 77.3727 } });
    expect(res.status).toBe(200);

    const saved = (await CustomerModel.findOne({ userId }).lean())!.addresses[0];
    expect(saved.landmark ?? '').toBe('');
    expect(saved.geo).toMatchObject({ lat: 28.6271, lng: 77.3727 });
  });
});
