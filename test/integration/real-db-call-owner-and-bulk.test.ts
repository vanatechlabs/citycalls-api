import request from 'supertest';
import { createApp } from '../../src/app';
import { connectTestDb, disconnectTestDb } from '../setup/testDb';
import { UserModel } from '../../src/modules/users/users.model';
import { BranchModel, SubBranchModel } from '../../src/modules/organization/organization.model';
import { RolePermissionModel } from '../../src/modules/config/rolePermissions.model';
import { RegistrationModel } from '../../src/modules/registrations/registration.model';
import { loadPermissionCache } from '../../src/lib/permissionCache';
import { signAccessToken } from '../../src/lib/jwt';

// The calls list's one-click actions against a real in-memory MongoDB: Call
// Owner (a person or a branch), moving many calls at once, and who may delete.
describe('Call Owner and bulk actions (real in-memory MongoDB)', () => {
  jest.setTimeout(60_000);
  const app = createApp();
  const API = '/api/v1/registrations';
  const tokens = { superAdmin: '', executive: '' };
  const ids = { executive: '', technician: '', branch: '', subBranch: '' };
  const call = {
    fullName: 'Vansh Chaudhary', email: 'vansh@example.com', phone: '9876543210', address: 'Raj Nagar', pincode: '201002',
    city: 'Ghaziabad', state: 'Uttar Pradesh', serviceName: 'AC Service', issues: ['Not cooling'], issueDescription: 'Not cooling',
  };
  const as = (token: string) => ({
    get: (path: string) => request(app).get(path).set('Authorization', `Bearer ${token}`),
    post: (path: string, body: object) => request(app).post(path).set('Authorization', `Bearer ${token}`).send(body),
    patch: (path: string, body: object) => request(app).patch(path).set('Authorization', `Bearer ${token}`).send(body),
    delete: (path: string) => request(app).delete(path).set('Authorization', `Bearer ${token}`),
  });
  const addCall = async (extra: object = {}) => {
    const res = await as(tokens.executive).post(API, { ...call, ...extra });
    expect(res.status).toBe(201);
    return res.body.data as { _id: string; registrationNo: string; callOwner?: { type: string; name: string; refId: string } };
  };

  beforeAll(async () => {
    await connectTestDb();
    const user = (name: string, role: string, mobile: string) =>
      UserModel.create({ name, email: `${mobile}@test.local`, mobile, passwordHash: 'x', role, status: 'ACTIVE' });
    const superAdmin = await user('Boss', 'SUPER_ADMIN', '9000000001');
    const executive = await user('Riya Call Desk', 'CALL_EXECUTIVE', '9000000002');
    const technician = await user('Ramesh Technician', 'TECHNICIAN', '9000000003');
    const branch = await BranchModel.create({ name: 'Noida', code: 'NOI' });
    const subBranch = await SubBranchModel.create({ name: 'Noida Ext', code: 'NOX', branchId: branch._id });
    await RolePermissionModel.create(['SUPER_ADMIN', 'CALL_EXECUTIVE'].flatMap((role) =>
      ['view', 'create', 'edit'].map((action) => ({ role, module: 'customers', action, dataScope: 'ALL' }))));
    await loadPermissionCache();
    tokens.superAdmin = signAccessToken({ sub: superAdmin._id.toString(), role: 'SUPER_ADMIN' });
    tokens.executive = signAccessToken({ sub: executive._id.toString(), role: 'CALL_EXECUTIVE' as never });
    Object.assign(ids, { executive: String(executive._id), technician: String(technician._id), branch: String(branch._id), subBranch: String(subBranch._id) });
  });

  afterAll(async () => {
    await disconnectTestDb();
  });

  it('offers office staff, branches and sub-branches — not technicians', async () => {
    const res = await as(tokens.executive).get(`${API}/owners`);
    expect(res.status).toBe(200);
    expect(res.body.data.staff.map((s: { name: string }) => s.name)).toEqual(['Boss', 'Riya Call Desk']);
    expect(res.body.data.branches).toEqual([{ refId: ids.branch, name: 'Noida' }]);
    expect(res.body.data.subBranches).toEqual([{ refId: ids.subBranch, name: 'Noida Ext', branch: 'Noida' }]);
  });

  it('saves an owner with the call, changes it, clears it and filters by it', async () => {
    const owned = await addCall({ callOwner: { type: 'STAFF', refId: ids.executive } });
    expect(owned.callOwner).toMatchObject({ type: 'STAFF', name: 'Riya Call Desk', refId: ids.executive });

    const moved = await as(tokens.executive).patch(`${API}/${owned._id}`, { callOwner: { type: 'SUB_BRANCH', refId: ids.subBranch } });
    expect(moved.body.data.callOwner).toMatchObject({ type: 'SUB_BRANCH', name: 'Noida Ext' });

    const filtered = await as(tokens.executive).get(`${API}?ownerId=${ids.subBranch}`);
    expect(filtered.body.data.items.map((r: { _id: string }) => r._id)).toEqual([owned._id]);

    // Editing something else leaves the owner alone; null clears it.
    const edited = await as(tokens.executive).patch(`${API}/${owned._id}`, { city: 'Noida' });
    expect(edited.body.data.callOwner.name).toBe('Noida Ext');
    const cleared = await as(tokens.executive).patch(`${API}/${owned._id}`, { callOwner: null });
    expect(cleared.body.data.callOwner).toBeUndefined();
    const none = await as(tokens.executive).get(`${API}?ownerId=none`);
    expect(none.body.data.items.map((r: { _id: string }) => r._id)).toContain(owned._id);
  });

  it('refuses a technician or unknown owner, and an owner from the public website form', async () => {
    expect((await as(tokens.executive).post(API, { ...call, callOwner: { type: 'STAFF', refId: ids.technician } })).status).toBe(422);
    expect((await as(tokens.executive).post(API, { ...call, callOwner: { type: 'BRANCH', refId: ids.subBranch } })).status).toBe(422);
    const publicBooking = await request(app).post('/api/v1/public/registrations')
      .send({ ...call, serviceSlug: 'ac-service', callOwner: { type: 'BRANCH', refId: ids.branch } });
    expect(publicBooking.status).toBe(422);
  });

  it('keeps an owner who has left when the call is edited', async () => {
    const leaver = await UserModel.create({ name: 'Old Staff', mobile: '9000000009', passwordHash: 'x', role: 'CALL_EXECUTIVE', status: 'ACTIVE' });
    const callOwner = { type: 'STAFF', refId: String(leaver._id) };
    const saved = await addCall({ callOwner });
    await UserModel.updateOne({ _id: leaver._id }, { status: 'INACTIVE' });
    const edited = await as(tokens.executive).patch(`${API}/${saved._id}`, { city: 'Delhi', callOwner });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ city: 'Delhi', callOwner: { name: 'Old Staff' } });
  });

  it('gives many calls to one owner in one go', async () => {
    const calls = [await addCall(), await addCall(), await addCall()];
    const res = await as(tokens.executive).post(`${API}/bulk-owner`, { ids: calls.map((c) => c._id), callOwner: { type: 'BRANCH', refId: ids.branch } });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ updated: 3, callOwner: { name: 'Noida' } });
    const saved = await RegistrationModel.find({ _id: { $in: calls.map((c) => c._id) } }).lean();
    expect(saved.every((r) => r.callOwner?.name === 'Noida' && r.updatedBy?.name === 'Riya Call Desk')).toBe(true);
  });

  it('moves many calls with one note and reports the ones that cannot move', async () => {
    const [a, b, closed] = [await addCall(), await addCall(), await addCall()];
    await RegistrationModel.updateOne({ _id: closed._id }, { status: 'CLOSED' });
    const res = await as(tokens.executive).post(`${API}/bulk-transition`, { ids: [a._id, b._id, closed._id], status: 'PENDING', partPending: true, note: 'Waiting for compressor' });
    expect(res.status).toBe(200);
    expect(res.body.data.moved).toBe(2);
    expect(res.body.data.failed).toEqual([expect.objectContaining({ id: closed._id, registrationNo: closed.registrationNo })]);
    const moved = await RegistrationModel.findById(a._id).lean();
    expect(moved).toMatchObject({ status: 'PENDING', partPending: true, lastNote: { note: 'Waiting for compressor', by: { name: 'Riya Call Desk' } } });
    expect((await RegistrationModel.findById(closed._id).lean())?.status).toBe('CLOSED');
    expect((await as(tokens.executive).post(`${API}/bulk-transition`, { ids: [a._id], status: 'ACTIVE', note: '' })).status).toBe(422);
  });

  it('lets only Super Admin delete calls', async () => {
    const target = await addCall();
    expect((await as(tokens.executive).delete(`${API}/${target._id}`)).status).toBe(403);
    expect((await as(tokens.executive).post(`${API}/bulk-delete`, { ids: [target._id] })).status).toBe(403);
    expect(await RegistrationModel.countDocuments({ _id: target._id })).toBe(1);
    expect((await as(tokens.superAdmin).delete(`${API}/${target._id}`)).status).toBe(200);
  });
});
