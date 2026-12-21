import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { connectTestDb, disconnectTestDb, clearTestDb } from '../setup/testDb';
import { signAccessToken, AccessTokenPayload } from '../../src/lib/jwt';
import { UserModel } from '../../src/modules/users/users.model';
import { VendorModel, VendorTechnicianModel } from '../../src/modules/vendors/vendors.model';

jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/permissionCache', () => ({
  getDataScope: (role: string) => (role === 'SUPER_ADMIN' ? 'ALL' : role.startsWith('VENDOR_') ? 'VENDOR' : undefined),
}));

describe('Vendor owner onboards technicians from the field app', () => {
  jest.setTimeout(120000);
  const app = createApp();
  const auth = (actor: AccessTokenPayload) => 'Bearer ' + signAccessToken(actor);
  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(clearTestDb);

  it('creates a technician login, links idempotently, refuses other accounts and toggles active', async () => {
    const vendor = await VendorModel.create({ companyName: 'Cool Fix', commissionModel: 'FIXED' });
    const other = await VendorModel.create({ companyName: 'Other', commissionModel: 'FIXED' });
    const owner: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'VENDOR_OWNER', vendorId: vendor.id };
    // The auth middleware loads the live account on every request, so the
    // owner must exist and be active (a token alone is not enough).
    await UserModel.create({ _id: owner.sub, name: 'Owner', mobile: '9876500099', passwordHash: 'unused', role: 'VENDOR_OWNER', vendorId: vendor.id, status: 'ACTIVE' });
    const path = `/api/v1/vendors/${vendor.id}/technicians`;

    const created = await request(app).post(path + '/invite').set('Authorization', auth(owner))
      .send({ name: 'Ravi Kumar', mobile: '9876500001', skills: ['AC'] }).expect(201);
    expect(created.body.data.userId).toMatchObject({ name: 'Ravi Kumar', mobile: '9876500001' });
    const user = await UserModel.findOne({ mobile: '9876500001' });
    expect(user).toMatchObject({ role: 'VENDOR_TECHNICIAN', status: 'ACTIVE' });
    expect(user?.vendorId?.toString()).toBe(vendor.id);

    await request(app).post(path + '/invite').set('Authorization', auth(owner))
      .send({ name: 'Ravi Kumar', mobile: '9876500001' }).expect(201);
    expect(await VendorTechnicianModel.countDocuments({ vendorId: vendor._id })).toBe(1);

    await UserModel.create({ name: 'A Customer', mobile: '9876500002', passwordHash: 'x', role: 'CUSTOMER' });
    await request(app).post(path + '/invite').set('Authorization', auth(owner))
      .send({ name: 'Someone', mobile: '9876500002' }).expect(409);
    expect((await UserModel.findOne({ mobile: '9876500002' }))?.role).toBe('CUSTOMER');

    await request(app).post(path + '/invite').set('Authorization', auth(owner))
      .send({ name: 'Bad', mobile: '12345' }).expect(422);
    await request(app).post(`/api/v1/vendors/${other.id}/technicians/invite`).set('Authorization', auth(owner))
      .send({ name: 'Sneaky', mobile: '9876500003' }).expect(404);

    const techId = created.body.data._id as string;
    await request(app).patch(`${path}/${techId}`).set('Authorization', auth(owner)).send({ active: false }).expect(200)
      .expect((res) => expect(res.body.data.active).toBe(false));
    await request(app).patch(`/api/v1/vendors/${other.id}/technicians/${techId}`).set('Authorization', auth(owner))
      .send({ active: true }).expect(404);
  });
});
