import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { signAccessToken } from '../../src/lib/jwt';
import { MigrationModel, pendingSetup, runMigrations, type Migration } from '../../src/migrations/runner';
import { UserModel } from '../../src/modules/users/users.model';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';

const mockSteps: Migration[] = [];
jest.mock('../../src/migrations', () => {
  const runner = jest.requireActual('../../src/migrations/runner');
  return { ...runner, get ALL_MIGRATIONS() { return mockSteps; } };
});

const app = createApp();

let people = 0;
async function tokenFor(role: string) {
  const sub = new Types.ObjectId().toString();
  await UserModel.create({ _id: sub, name: role, mobile: String(9000000000 + ++people), passwordHash: 'x', role, status: 'ACTIVE' });
  return `Bearer ${signAccessToken({ sub, role } as Parameters<typeof signAccessToken>[0])}`;
}
const status = async (token: string) => (await request(app).get('/api/v1/setup').set('Authorization', token).expect(200)).body.data.steps;
const press = (token: string) => request(app).post('/api/v1/setup/run').set('Authorization', token);

describe('the setup button that replaces seed scripts', () => {
  let runs = 0;
  const starter = (id: string, more: Partial<Migration> = {}): Migration => ({
    id, description: id, up: async () => { runs += 1; }, starter: { title: `Load ${id}` }, ...more,
  });

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => { await clearTestDb(); mockSteps.length = 0; runs = 0; });

  it('shows once, loads the content and never shows again', async () => {
    mockSteps.push(starter('tips'));
    const admin = await tokenFor('SUPER_ADMIN');
    expect(await status(admin)).toEqual([{ id: 'tips', title: 'Load tips', state: 'WAITING' }]);
    expect((await press(admin).expect(200)).body.data.steps).toEqual([]);
    expect(await status(admin)).toEqual([]);
    await press(admin).expect(200);
    expect(runs).toBe(1);
  });

  it('loads the content once when two people press at the same moment', async () => {
    mockSteps.push(starter('tips', { up: async () => { runs += 1; await new Promise((r) => setTimeout(r, 150)); } }));
    const [a, b] = [await tokenFor('SUPER_ADMIN'), await tokenFor('SUPER_ADMIN')];
    await Promise.all([press(a).expect(200), press(b).expect(200)]);
    expect(runs).toBe(1);
  });

  it('never shows when the content is already there', async () => {
    mockSteps.push(starter('tips', { starter: { title: 'Load tips', needed: async () => false } }));
    expect(await status(await tokenFor('SUPER_ADMIN'))).toEqual([]);
  });

  it('offers a failed step again, also one that runs by itself at start', async () => {
    let broken = true;
    const automatic: Migration = { id: 'links', description: 'Links', up: async () => { if (broken) throw new Error('no connection'); runs += 1; } };
    mockSteps.push(automatic);
    const admin = await tokenFor('SUPER_ADMIN');
    expect(await status(admin)).toEqual([]);
    jest.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    await runMigrations([automatic]);
    expect(await status(admin)).toEqual([{ id: 'links', title: 'Links', state: 'FAILED' }]);
    broken = false;
    expect((await press(admin).expect(200)).body.data.steps).toEqual([]);
    expect(runs).toBe(1);
  });

  it('takes over a step whose server stopped half way', async () => {
    mockSteps.push(starter('tips'));
    await MigrationModel.create({ _id: 'tips', description: 'tips', status: 'RUNNING', lockedUntil: new Date(Date.now() - 1000) });
    expect((await pendingSetup(mockSteps))[0].state).toBe('WAITING');
    await press(await tokenFor('SUPER_ADMIN')).expect(200);
    expect(runs).toBe(1);
  });

  it.each(['ADMIN', 'BRANCH_MANAGER', 'VENDOR_OWNER'])('is refused to %s', async (role) => {
    mockSteps.push(starter('tips'));
    const token = await tokenFor(role);
    await request(app).get('/api/v1/setup').set('Authorization', token).expect(403);
    await press(token).expect(403);
    expect(runs).toBe(0);
  });
});
