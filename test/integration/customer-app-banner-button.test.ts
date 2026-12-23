import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { connectTestDb, disconnectTestDb, clearTestDb } from '../setup/testDb';
import { signAccessToken, AccessTokenPayload } from '../../src/lib/jwt';
import { UserModel } from '../../src/modules/users/users.model';

jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/permissionCache', () => ({
  getDataScope: (role: string) => (role === 'SUPER_ADMIN' ? 'ALL' : undefined),
}));

// Admin → Customer App → Home / HiGlow / ClapPro Banner: "Show button" off
// must reach the app as empty button text (every app build hides an empty
// button), while the saved text stays for switching it back on.
describe('Customer app banners: hidden button', () => {
  jest.setTimeout(120000);
  const app = createApp();
  let token: string;

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    const admin: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'SUPER_ADMIN' };
    await UserModel.create({ _id: admin.sub, name: 'Admin', mobile: '9000000001', passwordHash: 'x', role: 'SUPER_ADMIN', status: 'ACTIVE' });
    token = 'Bearer ' + signAccessToken(admin);
  });

  const banner = {
    tagLine: 'Trusted Professionals',
    titleLine1: 'AC Service',
    titleLine2: '& Repair',
    description: 'Expert technicians for cooling.',
    buttonText: 'Book a Service',
  };

  it.each(['home-banners', 'salon-banners', 'helpnow-banners'])('%s: hide and show the button', async (kind) => {
    const admin = `/api/v1/customer-app/${kind}`;
    const pub = `/api/v1/public/customer-app/${kind}`;

    const created = await request(app).post(admin).set('Authorization', token)
      .send({ ...banner, showButton: false });
    expect(created.status).toBe(201);
    expect(created.body.data.showButton).toBe(false);
    const id = created.body.data._id as string;
    await request(app).patch(`${admin}/${id}`).set('Authorization', token)
      .send({ image: 'https://res.cloudinary.com/demo/banner.webp' }).expect(200);

    let listed = await request(app).get(pub).expect(200);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].buttonText).toBe('');
    expect(listed.body.data[0].showButton).toBe(false);

    // The admin list still has the text, so switching back on restores it.
    const adminList = await request(app).get(admin).set('Authorization', token).expect(200);
    expect(adminList.body.data[0].buttonText).toBe('Book a Service');

    await request(app).patch(`${admin}/${id}`).set('Authorization', token)
      .send({ showButton: true, buttonText: 'Book Now' }).expect(200);
    listed = await request(app).get(pub).expect(200);
    expect(listed.body.data[0].buttonText).toBe('Book Now');

    // A hidden button needs no text at all.
    const bare = await request(app).post(admin).set('Authorization', token)
      .send({ ...banner, buttonText: '', showButton: false });
    expect(bare.status).toBe(201);

    // A shown button still needs its text.
    const missing = await request(app).post(admin).set('Authorization', token)
      .send({ ...banner, buttonText: '' });
    expect(missing.status).toBe(422);
  });

  it.each(['home-banners', 'salon-banners', 'helpnow-banners'])('%s: hide and show every button at once', async (kind) => {
    const admin = `/api/v1/customer-app/${kind}`;
    const pub = `/api/v1/public/customer-app/${kind}`;
    const image = 'https://res.cloudinary.com/demo/banner.webp';

    await request(app).post(admin).set('Authorization', token).send({ ...banner, image }).expect(201);
    await request(app).post(admin).set('Authorization', token).send({ ...banner, image, buttonText: 'Book Now' }).expect(201);
    await request(app).post(admin).set('Authorization', token)
      .send({ ...banner, image, buttonText: '', showButton: false }).expect(201);

    const hidden = await request(app).post(`${admin}/button-visibility`).set('Authorization', token)
      .send({ showButton: false }).expect(200);
    expect(hidden.body.data).toEqual({ updated: 2, skipped: 0 });
    let listed = await request(app).get(pub).expect(200);
    expect(listed.body.data.map((b: { buttonText: string }) => b.buttonText)).toEqual(['', '', '']);

    // Showing again restores the saved text; the banner without text stays hidden.
    const shown = await request(app).post(`${admin}/button-visibility`).set('Authorization', token)
      .send({ showButton: true }).expect(200);
    expect(shown.body.data).toEqual({ updated: 2, skipped: 1 });
    listed = await request(app).get(pub).expect(200);
    expect(listed.body.data.map((b: { buttonText: string }) => b.buttonText).sort()).toEqual(['', 'Book Now', 'Book a Service']);

    await request(app).post(`${admin}/button-visibility`).set('Authorization', token).send({}).expect(422);
    await request(app).post(`${admin}/button-visibility`).send({ showButton: false }).expect(401);
  });
});
