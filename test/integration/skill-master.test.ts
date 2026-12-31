import request from 'supertest';
import { createApp } from '../../src/app';
import { MasterModel } from '../../src/modules/config/master.model';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { VendorSignupModel } from '../../src/modules/vendor-app/vendorApp.model';
import { VendorModel } from '../../src/modules/vendors/vendors.model';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';
import { newId, setUpRights, setUpSkills, signedIn } from '../setup/partners';

type Person = Awaited<ReturnType<typeof signedIn>>;

describe('Skill Master', () => {
  jest.setTimeout(60000);
  const app = createApp();
  let admin: Person; let boss: Person;
  const idOf = async (key: string) => (await MasterModel.findOne({ masterType: 'SKILL', key }))!.id as string;
  const codeOf = (res: request.Response) => res.body.errors?.[0]?.code;
  const remove = async (key: string, as = boss) => request(app).delete(`/api/v1/skills/${await idOf(key)}`).set(as.header);

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    await setUpRights();
    await setUpSkills();
    [admin, boss] = [await signedIn('ADMIN'), await signedIn('SUPER_ADMIN')];
  });

  it('keeps a skill somebody has: an employee, a vendor (also by its old name), or an open application', async () => {
    await EmployeeModel.create({ userId: newId(), branchId: newId(), partnerProfile: { skillKeys: ['AC_SERVICE'] } });
    await VendorModel.create({ companyName: 'V', skills: ['fridge'] });
    await VendorSignupModel.create({ companyName: 'S', contactName: 'S', mobile: '9811100001', city: 'N', partnerProfile: { skillKeys: ['TERMITE'] } });
    for (const key of ['AC_SERVICE', 'FRIDGE_REPAIR', 'TERMITE']) {
      const res = await remove(key);
      expect([key, res.status, codeOf(res)]).toEqual([key, 409, 'SKILL_IN_USE']);
    }
    await VendorSignupModel.updateMany({}, { $set: { status: 'REJECTED' } });
    expect((await remove('TERMITE')).status).toBe(200);
  });

  it('lets only a Super Admin delete, archive and restore', async () => {
    expect((await remove('TERMITE', admin)).status).toBe(403);
    const id = await idOf('TERMITE');
    await request(app).post(`/api/v1/skills/${id}/archive`).set(admin.header).expect(403);
    await request(app).post(`/api/v1/skills/${id}/archive`).set(boss.header).expect(200);
    const options = await request(app).get('/api/v1/public/onboarding/options').expect(200);
    expect(options.body.data.skills.map((s: { key: string }) => s.key).sort()).toEqual(['AC_SERVICE', 'FRIDGE_REPAIR']);
    expect(options.body.data.businessCategories.map((c: { key: string }) => c.key)).toEqual(['HOME_APPLIANCES', 'PEST_CONTROL']);
    await request(app).post(`/api/v1/skills/${id}/restore`).set(boss.header).expect(200);
    expect((await request(app).get('/api/v1/public/onboarding/options')).body.data.skills).toHaveLength(3);
  });
});
