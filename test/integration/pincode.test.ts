import request from 'supertest';
import { createApp } from '../../src/app';
import { resetPincodePause } from '../../src/modules/geo/geo.service';
import { PincodeModel } from '../../src/modules/geo/pincode.model';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';
import { setUpBranch, setUpRights, signedIn } from '../setup/partners';

// The postal service is always a stand-in here; tests never use the network.
describe('Pincode lookup', () => {
  jest.setTimeout(60000);
  const app = createApp();
  let postal: jest.SpyInstance;
  const answer = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });
  const noida = [{ Status: 'Success', PostOffice: [{ Name: 'Sector 45', District: 'Gautam Buddha Nagar', State: 'Uttar Pradesh', Country: 'India' }, { Name: 'Sector 16', District: 'Gautam Buddha Nagar', State: 'Uttar Pradesh', Country: 'India' }] }];
  const ask = (pincode: string) => request(app).get(`/api/v1/public/geo/pincode/${encodeURIComponent(pincode)}`);

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    resetPincodePause();
    postal = jest.spyOn(global, 'fetch').mockImplementation(answer(noida));
    await setUpBranch();
  });
  afterEach(() => postal.mockRestore());

  it('answers with city, district, state and localities, and asks only once', async () => {
    const first = await ask('201301').expect(200);
    expect(first.body.data).toMatchObject({ pincode: '201301', found: true, city: 'Gautam Buddha Nagar', district: 'Gautam Buddha Nagar', state: 'Uttar Pradesh', localities: ['Sector 16', 'Sector 45'], serviceable: true, source: 'POSTAL' });
    expect((await ask('201301').expect(200)).body.data.source).toBe('CACHE');
    const other = await ask('201304').expect(200);
    expect(other.body.data).toMatchObject({ serviceable: false, nearby: [{ pincode: '201301', localities: ['Sector 16', 'Sector 45'] }] });
    expect(postal).toHaveBeenCalledTimes(2);
    expect(String(postal.mock.calls[0][0])).toBe('https://api.postalpincode.in/pincode/201301');
  });

  it('never fails when the postal service is down, and stops waiting for it for a while', async () => {
    postal.mockRejectedValue(new Error('no network'));
    const body = (await ask('110001').expect(200)).body.data;
    expect(body).toEqual({ pincode: '110001', found: false, city: '', district: '', state: '', localities: [], serviceable: false, nearby: [], source: 'NONE' });
    await ask('110002').expect(200);
    expect(postal).toHaveBeenCalledTimes(1);
    expect(await PincodeModel.countDocuments()).toBe(0);
    for (const bad of [answer({ odd: true }), answer('<html>', 502), answer([{ Status: 'Success', PostOffice: null }])]) {
      resetPincodePause();
      postal.mockImplementation(bad);
      expect((await ask('110003').expect(200)).body.data.found).toBe(false);
    }
  });

  it('uses an old answer when there is no new one', async () => {
    await PincodeModel.create({ _id: '201301', found: true, city: 'Noida', district: 'GB Nagar', state: 'Uttar Pradesh', localities: ['Sector 1'], fetchedAt: new Date('2020-01-01') });
    postal.mockRejectedValue(new Error('no network'));
    expect((await ask('201301').expect(200)).body.data).toMatchObject({ found: true, city: 'Noida', source: 'CACHE' });
  });

  it('takes six digits and nothing else', async () => {
    for (const bad of ['12345', '012345', '2013011', '201301/../x', '201301?x=1', 'http://evil.test', '१२३४५६']) await ask(bad).expect((res) => expect([404, 422]).toContain(res.status));
    expect(postal).not.toHaveBeenCalled();
  });

  it('keeps the signed-in area check as it was', async () => {
    await setUpRights();
    const admin = await signedIn('ADMIN');
    const check = (pin: string) => request(app).get(`/api/v1/geo/pincode/${pin}`).set(admin.header).expect(200);
    expect((await check('201301')).body.data).toMatchObject({ serviceable: true, branchName: 'Noida', state: 'Uttar Pradesh', country: 'India' });
    expect((await check('201309')).body.data).toEqual({ serviceable: false, city: 'Gautam Buddha Nagar', district: 'Gautam Buddha Nagar', state: 'Uttar Pradesh', country: 'India' });
    postal.mockImplementation(answer([{ Status: 'Error', PostOffice: null }]));
    expect((await check('999999')).body.data).toEqual({ serviceable: false });
    await request(app).get('/api/v1/geo/pincode/201301').expect(401);
  });
});
