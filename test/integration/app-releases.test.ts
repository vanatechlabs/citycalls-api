import { createHash } from 'crypto';
import mongoose, { Types } from 'mongoose';
import request, { Response as TestResponse } from 'supertest';
import { createApp } from '../../src/app';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import { AppReleaseModel, ReleaseApp } from '../../src/modules/app-releases/appRelease.model';
import { UserModel } from '../../src/modules/users/users.model';
import { DEBUG_CERT, fakeApk, RELEASE_CERT } from '../setup/fakeApk';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';

jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/permissionCache', () => ({
  getDataScope: (role: string, module: string) => (role === 'SUPER_ADMIN' ? 'ALL' : role === 'BRANCH_MANAGER' && module === 'config' ? 'BRANCH' : undefined),
}));

const CUSTOMER = 'com.citycalls.customer';
const VENDOR = 'com.citycalls.citycalls_vendor';

describe('App updates: the office uploads an APK, phones are offered it', () => {
  jest.setTimeout(120000);
  const app = createApp();
  const api = '/api/v1';
  let bearer = '';
  const as = (actor: AccessTokenPayload) => 'Bearer ' + signAccessToken(actor);

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    // GridFS has no mongoose model, so clearTestDb doesn't know it.
    for (const name of ['apks.files', 'apks.chunks']) await mongoose.connection.db!.collection(name).deleteMany({});
    const id = new Types.ObjectId().toString();
    await UserModel.create({ _id: id, name: 'Admin', mobile: '9000000001', passwordHash: 'x', role: 'SUPER_ADMIN', status: 'ACTIVE' });
    bearer = as({ sub: id, role: 'SUPER_ADMIN' });
  });

  const start = (which: ReleaseApp, sizeBytes: number) => request(app).post(`${api}/app-releases/uploads`).set('Authorization', bearer).send({ app: which, sizeBytes });
  const part = (id: string, offset: number, data: Buffer) =>
    request(app).put(`${api}/app-releases/uploads/${id}/part?offset=${offset}`).set('Authorization', bearer).set('Content-Type', 'application/octet-stream').send(data);
  const finish = (id: string) => request(app).post(`${api}/app-releases/uploads/${id}/finish`).set('Authorization', bearer).send({});
  async function upload(which: ReleaseApp, apk: Buffer): Promise<TestResponse> {
    const { body } = await start(which, apk.length).expect(201);
    const half = Math.floor(apk.length / 2);
    await part(body.data.uploadId, 0, apk.subarray(0, half)).expect(200);
    await part(body.data.uploadId, half, apk.subarray(half)).expect(200);
    return finish(body.data.uploadId);
  }
  const publish = (id: string, body = {}) => request(app).post(`${api}/app-releases/${id}/publish`).set('Authorization', bearer).send(body);
  const latest = (which: ReleaseApp, versionCode: number, sdk = 34) => request(app).get(`${api}/public/app-releases/latest?app=${which}&versionCode=${versionCode}&sdk=${sdk}`).expect(200);
  const customer = (versionCode: number, more = {}) => fakeApk({ packageName: CUSTOMER, versionName: `1.${versionCode}.0`, versionCode, ...more });
  async function release(versionCode: number, settings: { notes?: string; mandatory?: boolean } = {}, more = {}) {
    const id = (await upload('CUSTOMER', customer(versionCode, more)).then((r) => r.body.data._id)) as string;
    await request(app).patch(`${api}/app-releases/${id}`).set('Authorization', bearer).send(settings).expect(200);
    await publish(id).expect(200);
    return id;
  }
  const storedFiles = () => mongoose.connection.db!.collection('apks.files').countDocuments();

  it('reads the version from the APK, keeps it a draft until published, then offers it to older phones only', async () => {
    const apk = customer(2, { utf8: true, paddingBytes: 1_500_000 });
    const saved = await upload('CUSTOMER', apk);
    expect(saved.status).toBe(201);
    const sha256 = createHash('sha256').update(apk).digest('hex');
    expect(saved.body.data).toMatchObject({
      app: 'CUSTOMER', versionName: '1.2.0', versionCode: 2, status: 'DRAFT', sizeBytes: apk.length, sha256, minSdk: 24, abis: ['arm64-v8a'],
      certSha256: createHash('sha256').update(RELEASE_CERT).digest('hex'), debugCert: false, debuggable: false,
    });
    const id = saved.body.data._id as string;
    expect((await latest('CUSTOMER', 1)).body.data).toBeNull();
    await request(app).get(`${api}/public/app-releases/${id}/apk`).expect(404);

    await request(app).patch(`${api}/app-releases/${id}`).set('Authorization', bearer).send({ notes: 'New Year look' }).expect(200);
    await publish(id).expect(200);
    const offer = (await latest('CUSTOMER', 1)).body.data;
    expect(offer).toEqual({ id, versionName: '1.2.0', versionCode: 2, notes: 'New Year look', mandatory: false, sizeBytes: apk.length, sha256, downloadPath: `/public/app-releases/${id}/apk` });
    expect((await latest('CUSTOMER', 2)).body.data).toBeNull();
    expect((await latest('VENDOR', 1)).body.data).toBeNull();
    expect((await latest('CUSTOMER', 1, 23)).body.data).toBeNull();

    const file = await request(app).get(`${api}${offer.downloadPath}`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c)).on('end', () => done(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(file.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect((file.body as Buffer).equals(apk)).toBe(true);
    await request(app).get(`${api}/public/app-releases/customer/download`).expect(200).expect('Content-Disposition', 'attachment; filename="CityCalls-1.2.0.apk"');
  });

  it('lets a phone carry on a broken download', async () => {
    const apk = customer(2, { paddingBytes: 2_500_000 });
    const id = (await upload('CUSTOMER', apk)).body.data._id as string;
    await publish(id).expect(200);
    const path = `${api}/public/app-releases/${id}/apk`;
    const from = apk.length - 1_200_000;
    const rest = await request(app).get(path).set('Range', `bytes=${from}-`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c)).on('end', () => done(null, Buffer.concat(chunks)));
    }).expect(206);
    expect(rest.headers['content-range']).toBe(`bytes ${from}-${apk.length - 1}/${apk.length}`);
    expect((rest.body as Buffer).equals(apk.subarray(from))).toBe(true);
    await request(app).get(path).set('Range', `bytes=${apk.length}-`).expect(416);
  });

  it('refuses the wrong app, unsigned, cut-short, 32-bit-only and non-APK files, and keeps nothing', async () => {
    const wrong = await upload('CUSTOMER', fakeApk({ packageName: VENDOR, versionCode: 2, versionName: '2' }));
    expect([wrong.status, wrong.body.errors[0].code]).toEqual([422, 'WRONG_APP']);
    expect(wrong.body.message).toContain('Vendor App');
    expect((await upload('CUSTOMER', customer(2, { cert: null }))).body.message).toContain('not signed');
    expect((await upload('CUSTOMER', customer(2, { abi: 'armeabi-v7a' }))).body.errors[0].code).toBe('WRONG_ABI');
    expect((await upload('CUSTOMER', customer(2).subarray(0, 1800))).status).toBe(422);
    expect((await upload('CUSTOMER', Buffer.alloc(4000, 1))).body.message).toContain('not an APK');
    await start('CUSTOMER', 300 * 1024 * 1024).expect(422);
    expect(await AppReleaseModel.countDocuments()).toBe(0);
    expect(await storedFiles()).toBe(0);
  });

  it('takes parts in order, accepts a repeated part, and will not finish early', async () => {
    const apk = customer(2);
    const { body } = await start('CUSTOMER', apk.length).expect(201);
    const id = body.data.uploadId as string;
    await part(id, 0, apk.subarray(0, 1000)).expect(200);
    expect((await part(id, 0, apk.subarray(0, 1000)).expect(200)).body.data.received).toBe(1000);
    await part(id, 1500, apk.subarray(1500)).expect(409);
    await finish(id).expect(409);
    await part(id, 1000, apk.subarray(1000)).expect(200);
    await part(id, apk.length, Buffer.from('extra')).expect(422);
    await finish(id).expect(201);
    await finish(id).expect(404);
    await part('..%2F..%2Fetc', 0, Buffer.from('x')).expect(404);
  });

  it('insists on a higher build number and warns when the signing key changed', async () => {
    await release(5);
    const same = (await upload('CUSTOMER', customer(5))).body.data._id as string;
    const refused = await publish(same).expect(409);
    expect(refused.body.errors[0].code).toBe('VERSION_NOT_HIGHER');
    expect(refused.body.message).toContain('+6');

    const debug = (await upload('CUSTOMER', customer(6, { cert: DEBUG_CERT, debuggable: true }))).body.data;
    expect(debug).toMatchObject({ debugCert: true, debuggable: true });
    expect((await publish(debug._id).expect(409)).body.errors[0].code).toBe('SIGNING_KEY_CHANGED');
    expect((await latest('CUSTOMER', 4)).body.data.versionCode).toBe(5);
    await publish(debug._id, { acceptNewKey: true }).expect(200);
    expect((await latest('CUSTOMER', 4)).body.data.versionCode).toBe(6);
  });

  it('keeps a required version required for phones that skipped it, even after its file is cleaned up', async () => {
    await release(2, { mandatory: true });
    for (const code of [3, 4, 5]) await release(code);
    expect((await latest('CUSTOMER', 1)).body.data).toMatchObject({ versionCode: 5, mandatory: true });
    expect((await latest('CUSTOMER', 2)).body.data).toMatchObject({ versionCode: 5, mandatory: false });
    expect(await storedFiles()).toBe(3);
  });

  it('stops offering a paused version, brings back the one before, and deletes only what is not live', async () => {
    await release(2);
    const id = await release(3);
    const act = (method: 'post' | 'delete', path: string) => request(app)[method](`${api}/app-releases/${path}`).set('Authorization', bearer);
    await act('delete', id).expect(409);
    await act('post', `${id}/pause`).expect(200);
    expect((await latest('CUSTOMER', 1)).body.data.versionCode).toBe(2);
    await request(app).get(`${api}/public/app-releases/${id}/apk`).expect(404);
    await publish(id).expect(200);
    await act('post', `${id}/pause`).expect(200);
    await act('delete', id).expect(200);
    expect(await storedFiles()).toBe(1);
    // The number was out on phones once, so it can't come back as another file.
    const again = (await upload('CUSTOMER', customer(3))).body.data._id as string;
    await publish(again).expect(409);
    const list = (await act('delete', again).expect(200)) && (await request(app).get(`${api}/app-releases?app=CUSTOMER`).set('Authorization', bearer).expect(200));
    expect(list.body.data.items.map((r: { versionCode: number; status: string }) => [r.versionCode, r.status])).toEqual([[3, 'ARCHIVED'], [2, 'LIVE']]);
  });

  it('is for head-office admins only', async () => {
    for (const role of ['BRANCH_MANAGER', 'TECHNICIAN'] as const) {
      const id = new Types.ObjectId().toString();
      await UserModel.create({ _id: id, name: role, mobile: role === 'TECHNICIAN' ? '9000000002' : '9000000003', passwordHash: 'x', role, status: 'ACTIVE' });
      await request(app).get(`${api}/app-releases?app=CUSTOMER`).set('Authorization', as({ sub: id, role })).expect(403);
      await request(app).post(`${api}/app-releases/uploads`).set('Authorization', as({ sub: id, role })).send({ app: 'CUSTOMER', sizeBytes: 5000 }).expect(403);
    }
    await request(app).get(`${api}/app-releases?app=CUSTOMER`).expect(401);
  });
});
