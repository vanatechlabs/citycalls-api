import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { connectTestDb, disconnectTestDb, clearTestDb } from '../setup/testDb';
import { signAccessToken, AccessTokenPayload } from '../../src/lib/jwt';
import { UserModel } from '../../src/modules/users/users.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { NotificationModel } from '../../src/modules/notifications/notificationTemplates.model';
import { PushCampaignModel } from '../../src/modules/notifications/pushCampaigns.model';
import { sendDuePushCampaigns } from '../../src/modules/notifications/pushCampaigns.service';

jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/permissionCache', () => ({
  getDataScope: (role: string) => (role === 'SUPER_ADMIN' ? 'ALL' : undefined),
}));

describe('Admin push messages and app-scoped notification lists', () => {
  jest.setTimeout(120000);
  const app = createApp();
  const auth = (actor: AccessTokenPayload) => 'Bearer ' + signAccessToken(actor);
  let admin: AccessTokenPayload;
  let techUserId: string;
  let vendorUserId: string;
  let customerUserId: string;

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    admin = { sub: new Types.ObjectId().toString(), role: 'SUPER_ADMIN' };
    await UserModel.create({ _id: admin.sub, name: 'Admin', mobile: '9000000001', passwordHash: 'x', role: 'SUPER_ADMIN', status: 'ACTIVE' });
    const tech = await UserModel.create({ name: 'Tech', mobile: '9000000002', passwordHash: 'x', role: 'TECHNICIAN', status: 'ACTIVE' });
    techUserId = tech.id;
    await EmployeeModel.create({ userId: tech._id, branchId: new Types.ObjectId(), employeeCode: 'E1', fcmTokens: ['tech-token'] } as never);
    const vendorUser = await UserModel.create({ name: 'Vendor tech', mobile: '9000000003', passwordHash: 'x', role: 'VENDOR_TECHNICIAN', status: 'ACTIVE', fcmTokens: ['vendor-token'] });
    vendorUserId = vendorUser.id;
    const customerUser = await UserModel.create({ name: 'Cust', mobile: '9000000004', passwordHash: 'x', role: 'CUSTOMER', status: 'ACTIVE' });
    customerUserId = customerUser.id;
    await CustomerModel.create({ name: 'Cust', userId: customerUser._id, contacts: [{ mobile: '9000000004', isPrimary: true }], fcmTokens: ['cust-token'] } as never);
  });

  it('schedules, cancels and sends a message to both apps (in-app copy when Firebase is off)', async () => {
    const later = new Date(Date.now() + 3600_000).toISOString();
    const scheduled = await request(app).post('/api/v1/push-campaigns').set('Authorization', auth(admin))
      .send({ title: 'Diwali offer', body: '20% off on AC service', audience: 'ALL', scheduledAt: later }).expect(201);
    expect(scheduled.body.data.status).toBe('SCHEDULED');
    await request(app).post(`/api/v1/push-campaigns/${scheduled.body.data._id}/cancel`).set('Authorization', auth(admin)).expect(200);
    await request(app).post(`/api/v1/push-campaigns/${scheduled.body.data._id}/cancel`).set('Authorization', auth(admin)).expect(409);

    await request(app).post('/api/v1/push-campaigns').set('Authorization', auth(admin))
      .send({ title: 'Bad', body: 'x', audience: 'ALL', imageUrl: 'http://not-secure.example/a.png' }).expect(422);

    const due = await PushCampaignModel.create({ title: 'Happy Diwali', body: 'From CityCalls', audience: 'ALL', status: 'SCHEDULED', scheduledAt: new Date(Date.now() - 1000), createdBy: admin.sub });
    expect(await sendDuePushCampaigns()).toBe(1);
    const sent = await PushCampaignModel.findById(due._id).lean();
    expect(sent?.status).toBe('SENT');
    expect(sent?.pushSkipped).toBe(true);
    expect(sent?.stats.recipients).toBe(3);

    const copies = await NotificationModel.find({ campaignId: due._id }).lean();
    expect(copies.map((c) => `${c.audience}:${c.recipientUserId}`).sort()).toEqual(
      [`CUSTOMER:${customerUserId}`, `VENDOR:${techUserId}`, `VENDOR:${vendorUserId}`].sort()
    );

    const status = await request(app).get('/api/v1/push-campaigns/status').set('Authorization', auth(admin)).expect(200);
    expect(status.body.data.customerApp.devices).toBe(1);
    expect(status.body.data.vendorApp.devices).toBe(2);
  });

  it('keeps a staff member\'s own customer-side messages out of the admin bell', async () => {
    const userId = new Types.ObjectId(admin.sub);
    await NotificationModel.create([
      { triggerKey: 'SLA_BREACHED', channel: 'IN_APP', audience: 'STAFF', recipientUserId: userId, body: 'SLA breached', status: 'SENT' },
      { triggerKey: 'ESTIMATE_SHARED', channel: 'IN_APP', audience: 'CUSTOMER', recipientUserId: userId, body: 'Estimate ready', status: 'SENT' },
      // Saved before `audience` existed: judged by its trigger.
      { triggerKey: 'SERVICE_REQUEST_TECHNICIAN_EN_ROUTE', channel: 'IN_APP', recipientUserId: userId, body: 'On the way', status: 'SENT' },
      { triggerKey: 'SERVICE_REQUEST_ASSIGNED', channel: 'IN_APP', recipientUserId: userId, body: 'Job assigned', status: 'SENT' },
      { triggerKey: 'SLA_BREACHED', channel: 'PUSH', audience: 'STAFF', recipientUserId: userId, body: 'SLA breached', status: 'SENT' },
    ]);
    const bell = await request(app).get('/api/v1/notifications').query({ channel: 'IN_APP', audience: 'STAFF' }).set('Authorization', auth(admin)).expect(200);
    expect(bell.body.data.map((n: { body: string }) => n.body).sort()).toEqual(['Job assigned', 'SLA breached']);
    const count = await request(app).get('/api/v1/notifications/unread-count').query({ channel: 'IN_APP', audience: 'STAFF' }).set('Authorization', auth(admin)).expect(200);
    expect(count.body.data.count).toBe(2);
    const customerApp = await request(app).get('/api/v1/notifications').query({ channel: 'IN_APP', audience: 'CUSTOMER' }).set('Authorization', auth(admin)).expect(200);
    expect(customerApp.body.data.map((n: { body: string }) => n.body).sort()).toEqual(['Estimate ready', 'Job assigned', 'On the way']);
  });
});
