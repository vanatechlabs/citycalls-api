import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../../src/app';
import { signAccessToken } from '../../src/lib/jwt';
import { deleteNeedsSuperAdmin } from '../../src/middleware/superAdminDelete.middleware';
import { loadPermissionCache } from '../../src/lib/permissionCache';
import { RolePermissionModel } from '../../src/modules/config/rolePermissions.model';
import { UserModel } from '../../src/modules/users/users.model';
import { connectTestDb, disconnectTestDb } from '../setup/testDb';

// Hundreds of requests in one run would only measure the rate limiter.
jest.mock('../../src/middleware/rateLimit.middleware', () => ({
  ...jest.requireActual('../../src/middleware/rateLimit.middleware'),
  generalApiRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

// Walks the real router, so a DELETE route added next year is covered without
// anyone remembering to add it here.
interface Layer {
  route?: { path: string | string[]; methods: Record<string, boolean> };
  handle?: { stack?: Layer[] };
}

function deletePaths(layers: Layer[]): string[] {
  return layers.flatMap((layer) => {
    if (layer.route) return layer.route.methods.delete ? [layer.route.path].flat() : [];
    return layer.handle?.stack ? deletePaths(layer.handle.stack) : [];
  });
}

const app = createApp();
const id = new mongoose.Types.ObjectId().toString();
const routes = [...new Set(
  deletePaths((app as unknown as { router: { stack: Layer[] } }).router.stack)
    .map((path) => (/^\/(me|sessions)\b/.test(path) ? `/auth${path}` : path)),
)];
const urlOf = (path: string) => path.replace(/:[A-Za-z]+/g, id);
const tokenFor = (role: string) => signAccessToken({ sub: id, role } as Parameters<typeof signAccessToken>[0]);

const MESSAGE = /Only a Super Admin can delete/;
const guarded = routes.filter((path) => deleteNeedsSuperAdmin(urlOf(path)));
const selfService = routes.filter((path) => !deleteNeedsSuperAdmin(urlOf(path)));

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

describe('only a Super Admin can delete', () => {
  it('finds the delete routes', () => {
    expect(guarded.length).toBeGreaterThan(40);
  });

  it('leaves out only a person\'s own sessions, phones, addresses and uploads', () => {
    expect(selfService.sort()).toEqual([
      '/app-releases/uploads/:uploadId',
      '/auth/me/fcm-token',
      '/auth/sessions/:id',
      '/customers/me/addresses/:addressId',
      '/customers/me/fcm-token',
      '/employees/me/fcm-token',
      '/files/:id',
    ]);
  });

  it.each(['ADMIN', 'BRANCH_MANAGER', 'CRM_EXECUTIVE', 'VENDOR_OWNER', 'TECHNICIAN', 'CUSTOMER'])('refuses %s on every one', async (role) => {
    const token = tokenFor(role);
    const open: string[] = [];
    for (const path of guarded) {
      const res = await request(app).delete(`/api/v1${urlOf(path)}`).set('Authorization', `Bearer ${token}`);
      if (res.status !== 403 || !MESSAGE.test(JSON.stringify(res.body))) open.push(`${path} -> ${res.status}`);
    }
    expect(open).toEqual([]);
  });

  it('also covers deleting several calls at once, which is a POST', async () => {
    const res = await request(app).post('/api/v1/registrations/bulk-delete').set('Authorization', `Bearer ${tokenFor('ADMIN')}`).send({ ids: [id] });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toMatch(MESSAGE);
  });

  it('refuses a Super Admin who is signed in as a customer', async () => {
    const token = signAccessToken({ sub: id, role: 'SUPER_ADMIN', persona: 'CUSTOMER' } as Parameters<typeof signAccessToken>[0]);
    const res = await request(app).delete(`/api/v1/customers/${id}`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('is not fooled by letter case or a trailing slash', async () => {
    const token = tokenFor('ADMIN');
    for (const url of [`/api/v1/Customers/${id}`, `/api/v1/customers/${id}/`, `/API/V1/customers/${id}`]) {
      const res = await request(app).delete(url).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).toMatch(MESSAGE);
    }
  });

  it('lets a Super Admin through to the record itself', async () => {
    // Its own id: the account check remembers for a while that `id` is nobody.
    const adminId = new mongoose.Types.ObjectId().toString();
    const token = signAccessToken({ sub: adminId, role: 'SUPER_ADMIN' });
    await UserModel.create({ _id: adminId, name: 'Admin', mobile: '9000000001', passwordHash: 'x', role: 'SUPER_ADMIN', status: 'ACTIVE' });
    await RolePermissionModel.create({ role: 'SUPER_ADMIN', module: 'organization', action: 'edit', dataScope: 'ALL' });
    await loadPermissionCache();
    const res = await request(app).delete(`/api/v1/branches/${id}`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });
});
