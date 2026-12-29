import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../src/app';
import { signAccessToken } from '../../src/lib/jwt';
import { StorefrontConfigModel, StorefrontThemeModel } from '../../src/modules/customer-app/storefront/storefront.model';
import { UserModel } from '../../src/modules/users/users.model';
import { clearTestDb } from '../setup/testDb';

jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/permissionCache', () => ({ getDataScope: () => 'ALL' }));

// What the admin's 3D look editor sends.
const look = (enabled: boolean, material = 'gold') => ({
  enabled, scene: 'auto', place: 'top', quality: 'auto',
  grading: { on: true, strength: 70, look: 'cinematic' },
  geometry: { on: true, strength: 80 },
  pbr: { on: true, strength: 60, material },
  reflections: { on: true, strength: 70 },
  bloom: { on: true, strength: 55 },
  fog: { on: false, strength: 45 },
});

// The scene filmed for phones, as the admin uploads it.
const clip = (name: string) => ({ image: `https://res.cloudinary.com/demo/${name}.webp`, look: 'abc123' });
const tint = Array.from({ length: 20 }, (_, i) => (i % 6 === 0 ? 1.2 : 0));

describe('3D look of a theme, for the customer and the partner app', () => {
  jest.setTimeout(120000);
  const app = createApp();
  let db: MongoMemoryReplSet;
  let bearer = '';
  const send = (method: 'post' | 'put' | 'patch', path: string, body: object) => request(app)[method](`/api/v1${path}`).set('Authorization', bearer).send(body);
  const festival = async () => (await request(app).get('/api/v1/public/customer-app/storefront').expect(200)).body.data.festivals[0];
  const partner = async () => (await request(app).get('/api/v1/public/vendor-app/theme').expect(200)).body.data.festivals[0];
  const day = 86400000;
  const theme = (graphics?: object, graphicsClip?: object) => ({
    key: 'newyear-test', name: 'New Year', base: 'newyear', header: ['#0B1026', '#1B2A5C'], active: true, festive: true,
    startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + day).toISOString(), ...(graphics ? { graphics } : {}), ...(graphicsClip ? { graphicsClip } : {}),
  });

  // Saving a theme uses a transaction, which needs a replica set.
  beforeAll(async () => {
    db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(db.getUri());
    await Promise.all([StorefrontThemeModel.init(), StorefrontConfigModel.init()]);
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });
  beforeEach(async () => {
    await clearTestDb();
    const id = new Types.ObjectId().toString();
    await UserModel.create({ _id: id, name: 'Admin', mobile: '9000000001', passwordHash: 'x', role: 'SUPER_ADMIN', status: 'ACTIVE' });
    bearer = 'Bearer ' + signAccessToken({ sub: id, role: 'SUPER_ADMIN' });
  });

  it('sends phones the filmed scene only while the look is switched on, and keeps it through other edits', async () => {
    const { body } = await send('post', '/customer-app/storefront/themes', theme(look(true), { ...clip('newyear'), tint })).expect(201);
    const path = `/customer-app/storefront/themes/${body.data._id}`;
    const forPhones = { image: clip('newyear').image, place: 'top', tint };
    expect((await festival()).graphics).toEqual(forPhones);
    await send('patch', path, { name: 'New Year 2' }).expect(200);
    expect(await festival()).toMatchObject({ name: 'New Year 2', graphics: forPhones });
    await send('patch', path, { graphics: look(false) }).expect(200);
    expect(await festival()).not.toHaveProperty('graphics');
  });

  it('sends nothing before the scene is filmed, and refuses unknown scenes, strengths and links', async () => {
    const path = '/customer-app/storefront/themes';
    await send('post', path, theme({ ...look(true), scene: 'volcano' })).expect(422);
    await send('post', path, theme({ ...look(true), bloom: { on: true, strength: 101 } })).expect(422);
    await send('post', path, theme(look(true), { image: 'javascript:alert(1)', look: 'x' })).expect(422);
    await send('post', path, theme(look(true), { ...clip('a'), tint: [1, 2] })).expect(422);
    await send('post', path, theme(look(true))).expect(201);
    expect(await festival()).not.toHaveProperty('graphics');
  });

  it('dresses the partner app like the theme, in its own look, or without 3D', async () => {
    await send('post', '/customer-app/storefront/themes', theme(look(true), clip('newyear'))).expect(201);
    expect((await partner()).graphics.image).toBe(clip('newyear').image);
    // The own look has no clip for this festival yet: keep the theme's.
    await send('put', '/vendor-app/settings', { graphicsMode: 'CUSTOM', graphics: look(true, 'silver'), graphicsClips: [{ key: 'other', ...clip('other') }] }).expect(200);
    expect((await partner()).graphics.image).toBe(clip('newyear').image);
    await send('put', '/vendor-app/settings', { graphicsClips: [{ key: 'newyear-test', ...clip('silver') }] }).expect(200);
    expect((await partner()).graphics).toEqual({ image: clip('silver').image, place: 'top' });
    expect((await festival()).graphics.image).toBe(clip('newyear').image);
    await send('put', '/vendor-app/settings', { graphicsMode: 'OFF' }).expect(200);
    expect(await partner()).not.toHaveProperty('graphics');
    // The own look is still there when the office switches back to it.
    const saved = await send('put', '/vendor-app/settings', { graphicsMode: 'CUSTOM' }).expect(200);
    expect(saved.body.data.graphics).toMatchObject(look(true, 'silver'));
    expect((await partner()).graphics.image).toBe(clip('silver').image);
  });
});
