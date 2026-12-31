import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { ActivityLogModel } from '../../src/modules/audit/activityLog.model';
import { signAccessToken } from '../../src/lib/jwt';
import { campaignNameForTrigger, isWhatsAppEnabled } from '../../src/lib/whatsappAdapter';
import { ConnectionModel, loadConnections } from '../../src/modules/config/connections.service';
import { UserModel } from '../../src/modules/users/users.model';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';

const app = createApp();
let people = 0;
async function tokenFor(role: string) {
  const sub = new Types.ObjectId().toString();
  await UserModel.create({ _id: sub, name: role, mobile: String(9100000000 + ++people), passwordHash: 'x', role, status: 'ACTIVE' });
  return `Bearer ${signAccessToken({ sub, role } as Parameters<typeof signAccessToken>[0])}`;
}
const put = (token: string, key: string, version: number, values: object) => request(app).put(`/api/v1/connections/${key}`).set('Authorization', token).send({ version, values });
const groupOf = (body: { data: { key: string }[] }, key: string) => body.data.find((g) => g.key === key) as unknown as { version: number; fields: { key: string; source: string; value: unknown }[] };

describe('keys and campaign names saved in the panel', () => {
  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => { await clearTestDb(); await loadConnections(); });

  it('are used at once, hide secrets, and give way to the server value when removed', async () => {
    const admin = await tokenFor('SUPER_ADMIN');
    const serverName = env.aisensy.serviceBookingCampaign;
    const saved = await put(admin, 'whatsapp', 0, { enabled: true, apiKey: 'made-up-key-123', loginOtpCampaign: 'new_login', serviceBookingCampaign: 'new_booking' }).expect(200);
    expect(isWhatsAppEnabled()).toBe(true);
    expect(env.aisensy.apiKey).toBe('made-up-key-123');
    expect(campaignNameForTrigger('OTP_LOGIN')).toBe('new_login');
    expect(JSON.stringify(saved.body)).not.toContain('made-up-key-123');
    expect(JSON.stringify(await ConnectionModel.find().lean())).not.toContain('made-up-key-123');
    expect(JSON.stringify(await ActivityLogModel.find().lean())).not.toContain('made-up-key-123');
    const group = groupOf(saved.body, 'whatsapp');
    expect(group.fields.find((f) => f.key === 'apiKey')).toMatchObject({ source: 'PANEL', value: null });

    // A restarted server reads them again.
    Object.assign(env.aisensy, { loginOtpCampaign: undefined });
    await loadConnections();
    expect(campaignNameForTrigger('OTP_LOGIN')).toBe('new_login');

    await put(admin, 'whatsapp', group.version, { serviceBookingCampaign: '' }).expect(200);
    expect(env.aisensy.serviceBookingCampaign).toBe(serverName);
    expect(env.aisensy.apiKey).toBe('made-up-key-123');
  });

  it('are for a Super Admin only', async () => {
    const office = await tokenFor('ADMIN');
    await request(app).get('/api/v1/connections').expect(401);
    await request(app).get('/api/v1/connections').set('Authorization', office).expect(403);
    await put(office, 'payments', 0, { keyId: 'x' }).expect(403);
    expect(await ConnectionModel.countDocuments()).toBe(0);
  });

  it('refuse wrong values, unknown fields and an outdated screen', async () => {
    const admin = await tokenFor('SUPER_ADMIN');
    await put(admin, 'whatsapp', 0, { serviceBookingMediaUrl: 'javascript:alert(1)' }).expect(422);
    await put(admin, 'email', 0, { port: 99999 }).expect(422);
    await put(admin, 'collect', 0, { upiId: 'not a upi' }).expect(422);
    await put(admin, 'collect', 0, { upiId: 'example@bank' }).expect(200);
    expect(env.collect.upiId).toBe('example@bank');
    await put(admin, 'whatsapp', 0, { jwtAccessSecret: 'x' }).expect(422);
    await put(admin, 'server', 0, { port: 1 }).expect(422);
    const both = await Promise.all([put(admin, 'email', 0, { host: 'one.example' }), put(admin, 'email', 0, { host: 'two.example' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await put(admin, 'email', 0, { host: 'late.example' }).expect(409);
  });
});
