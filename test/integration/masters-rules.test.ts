import request from 'supertest';
import { Types } from 'mongoose';
import { createApp } from '../../src/app';
import { signAccessToken } from '../../src/lib/jwt';
import { MasterModel } from '../../src/modules/config/master.model';
import { UserModel } from '../../src/modules/users/users.model';
import { VendorModel } from '../../src/modules/vendors/vendors.model';
import { connectTestDb, disconnectTestDb } from '../setup/testDb';

jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/permissionCache', () => ({ getDataScope: () => 'ALL' }));

describe('Masters: skills and business categories', () => {
  const app = createApp();
  const ids = { ADMIN: new Types.ObjectId().toString(), SUPER_ADMIN: new Types.ObjectId().toString() };
  const as = (role: keyof typeof ids) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[role], role })}` });
  const url = (type: string, id: unknown) => `/api/v1/masters/${type}/${id}`;

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await Promise.all([MasterModel.deleteMany({}), VendorModel.deleteMany({}), UserModel.deleteMany({})]);
    await UserModel.create([
      { _id: ids.ADMIN, name: 'Office', mobile: '9000000101', passwordHash: 'unused', role: 'ADMIN' },
      { _id: ids.SUPER_ADMIN, name: 'Owner', mobile: '9000000102', passwordHash: 'unused', role: 'SUPER_ADMIN' },
    ]);
  });

  it('keeps a business category while anything points at it, and deletes it for a Super Admin once nothing does', async () => {
    const category = await MasterModel.create({ masterType: 'BUSINESS_CATEGORY', key: 'PAINT', label: 'Paint work' });
    const service = await MasterModel.create({ masterType: 'SERVICE_CATEGORY', key: 'WALLS', label: 'Walls', meta: { businessCategory: 'PAINT' } });
    const vendor = await VendorModel.collection.insertOne({ companyName: 'Made-up Painters', partnerProfile: { businessCategories: ['PAINT'] } });
    const target = url('BUSINESS_CATEGORY', category.id);
    await request(app).delete(target).set(as('ADMIN')).expect(403);
    const refused = await request(app).delete(target).set(as('SUPER_ADMIN')).expect(409);
    expect(refused.body.message).toContain('1 service categories, 1 vendors');
    await MasterModel.deleteOne({ _id: service._id });
    await VendorModel.collection.deleteOne({ _id: vendor.insertedId });
    await request(app).delete(target).set(as('SUPER_ADMIN')).expect(200);
    expect(await MasterModel.countDocuments()).toBe(0);
  });

  it('follows the Skill Master’s own rules when a skill is deleted here', async () => {
    const skill = await MasterModel.create({ masterType: 'SKILL', key: 'WALL_PAINT', label: 'Wall painting', meta: { businessCategories: ['PAINT'] } });
    await VendorModel.collection.insertOne({ companyName: 'Made-up Painters', partnerProfile: { skillKeys: ['WALL_PAINT'] } });
    const refused = await request(app).delete(url('SKILL', skill.id)).set(as('SUPER_ADMIN')).expect(409);
    expect(refused.body.errors[0].code).toBe('SKILL_IN_USE');
    await VendorModel.collection.deleteMany({});
    await request(app).delete(url('SKILL', skill.id)).set(as('SUPER_ADMIN')).expect(200);
  });

  it('never changes a key that partners and jobs store, but renames and archives freely', async () => {
    const category = await MasterModel.create({ masterType: 'BUSINESS_CATEGORY', key: 'PAINT', label: 'Paint work' });
    const target = url('BUSINESS_CATEGORY', category.id);
    expect((await request(app).patch(target).set(as('ADMIN')).send({ key: 'COLOUR' }).expect(409)).body.errors[0].code).toBe('KEY_LOCKED');
    await request(app).patch(target).set(as('ADMIN')).send({ key: 'PAINT', label: 'Painting', active: false }).expect(200);
    expect(await MasterModel.findById(category.id).lean()).toMatchObject({ key: 'PAINT', label: 'Painting', active: false });
  });
});
