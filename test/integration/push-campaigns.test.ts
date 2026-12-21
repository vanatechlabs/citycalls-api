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
import { sendDuePushCampaigns, nextDailySendAt } from '../../src/modules/notifications/pushCampaigns.service';
import { FirebaseKeyModel } from '../../src/modules/notifications/firebaseKey.model';
import { firebaseKeyCheck } from '../../src/modules/notifications/firebaseKey.service';
import { isPushEnabled, setUploadedFirebaseKey } from '../../src/lib/pushAdapter';
import { openSecret } from '../../src/lib/secretBox';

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
  afterEach(() => {
    setUploadedFirebaseKey(null);
    jest.restoreAllMocks();
  });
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

  // India date (YYYY-MM-DD) n days from now.
  const indiaDate = (days: number) => new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);

  it('sends a daily message every morning until the last day, taking turns between messages', async () => {
    await request(app).post('/api/v1/push-campaigns').set('Authorization', auth(admin))
      .send({ title: 'x', body: 'y', audience: 'CUSTOMER', repeat: 'DAILY' }).expect(422);
    await request(app).post('/api/v1/push-campaigns').set('Authorization', auth(admin))
      .send({ title: 'x', body: 'y', audience: 'CUSTOMER', repeat: 'DAILY', repeatUntil: indiaDate(70) }).expect(422);

    const created = await request(app).post('/api/v1/push-campaigns').set('Authorization', auth(admin))
      .send({
        title: 'Merry Christmas! 🎄', body: 'Day one', audience: 'ALL',
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
        repeat: 'DAILY', repeatUntil: indiaDate(3), dailyTime: '09:00',
        variants: [{ title: 'Christmas week', body: 'Day two' }, { title: 'Last days', body: 'Day three' }],
      }).expect(201);
    const firstId = created.body.data._id;
    expect(created.body.data.repeat).toBe('DAILY');
    expect(created.body.data.occurrence).toBe(1);

    // Day 1 goes out; day 2 is queued for 9:00 India time the next day, with the next message.
    await PushCampaignModel.updateOne({ _id: firstId }, { $set: { scheduledAt: new Date(Date.now() - 1000) } });
    expect(await sendDuePushCampaigns()).toBe(1);
    const day1 = await PushCampaignModel.findById(firstId).lean();
    expect(day1?.status).toBe('SENT');
    const day2 = await PushCampaignModel.findOne({ seriesId: firstId, occurrence: 2 }).lean();
    expect(day2).toMatchObject({ status: 'SCHEDULED', title: 'Christmas week', body: 'Day two', audience: 'ALL', repeat: 'DAILY' });
    expect(day2!.scheduledAt.toISOString()).toBe(nextDailySendAt(day1!.scheduledAt, '09:00').toISOString());
    const india = new Date(day2!.scheduledAt.getTime() + 330 * 60_000);
    expect([india.getUTCHours(), india.getUTCMinutes()]).toEqual([9, 0]);

    // Day 2 sends, day 3 gets the third message; cancelling day 3 ends the series.
    await PushCampaignModel.updateOne({ _id: day2!._id }, { $set: { scheduledAt: new Date(Date.now() - 1000) } });
    expect(await sendDuePushCampaigns()).toBe(1);
    const day3 = await PushCampaignModel.findOne({ seriesId: firstId, occurrence: 3 }).lean();
    expect(day3).toMatchObject({ status: 'SCHEDULED', title: 'Last days', body: 'Day three' });
    await request(app).post(`/api/v1/push-campaigns/${day3!._id}/cancel`).set('Authorization', auth(admin)).expect(200);
    expect(await sendDuePushCampaigns()).toBe(0);
    expect(await PushCampaignModel.countDocuments({ seriesId: firstId })).toBe(3);

    // A series whose last day is today stops after today's send.
    const today = await request(app).post('/api/v1/push-campaigns').set('Authorization', auth(admin))
      .send({ title: 'Only today', body: 'z', audience: 'CUSTOMER', scheduledAt: new Date(Date.now() + 120_000).toISOString(), repeat: 'DAILY', repeatUntil: indiaDate(0) });
    if (today.status === 201) {
      await PushCampaignModel.updateOne({ _id: today.body.data._id }, { $set: { scheduledAt: new Date(Date.now() - 1000) } });
      await sendDuePushCampaigns();
      expect(await PushCampaignModel.countDocuments({ seriesId: today.body.data._id })).toBe(1);
    } else {
      // Two minutes from now is already tomorrow in India: the last day is before the first send.
      expect(today.status).toBe(422);
    }
  });

  it('lets only Super Admin upload the Firebase key, refuses the app file, and keeps it encrypted', async () => {
    const verify = jest.spyOn(firebaseKeyCheck, 'verify').mockResolvedValue(undefined);
    const serviceAccount = {
      type: 'service_account', project_id: 'citycalls', private_key_id: 'abc123',
      private_key: '-----BEGIN PRIVATE KEY-----\nMIIEfakekeyfortests\n-----END PRIVATE KEY-----\n',
      client_email: 'firebase-adminsdk-x@citycalls.iam.gserviceaccount.com',
    };
    const put = (actor: AccessTokenPayload, body: object) => request(app).put('/api/v1/push-campaigns/firebase-key').set('Authorization', auth(actor)).send(body);

    const before = await request(app).get('/api/v1/push-campaigns/firebase-key').set('Authorization', auth(admin)).expect(200);
    expect(before.body.data).toMatchObject({ ready: false, source: null, uploaded: null, expectedProjectId: 'citycalls' });

    const officeAdmin = await UserModel.create({ name: 'Office', mobile: '9000000009', passwordHash: 'x', role: 'ADMIN', status: 'ACTIVE' });
    await put({ sub: officeAdmin.id, role: 'ADMIN' }, { serviceAccount: JSON.stringify(serviceAccount) }).expect(403);
    const appFile = await put(admin, { serviceAccount: JSON.stringify({ project_info: { project_id: 'citycalls' }, client: [] }) }).expect(422);
    expect(JSON.stringify(appFile.body)).toContain('google-services.json');
    await put(admin, { serviceAccount: JSON.stringify({ ...serviceAccount, project_id: 'someone-else' }) }).expect(422);
    await put(admin, { serviceAccount: 'not json' }).expect(422);
    expect(verify).not.toHaveBeenCalled();

    verify.mockRejectedValueOnce(new Error('invalid_grant'));
    await put(admin, { serviceAccount: JSON.stringify(serviceAccount) }).expect(422);
    expect(isPushEnabled()).toBe(false);

    const saved = await put(admin, { serviceAccount: JSON.stringify(serviceAccount) }).expect(200);
    expect(saved.body.data).toMatchObject({ ready: true, source: 'ADMIN', uploaded: { projectId: 'citycalls', clientEmail: serviceAccount.client_email, savedBy: 'Admin' } });
    expect(JSON.stringify(saved.body)).not.toContain('PRIVATE KEY');
    expect(isPushEnabled()).toBe(true);
    const status = await request(app).get('/api/v1/push-campaigns/status').set('Authorization', auth(admin)).expect(200);
    expect(status.body.data.firebaseReady).toBe(true);

    const doc = await FirebaseKeyModel.findOne({ key: 'FIREBASE' }).lean();
    expect(doc?.sealedJson).toBeDefined();
    expect(doc!.sealedJson).not.toContain('PRIVATE KEY');
    expect(JSON.parse(openSecret(doc!.sealedJson!)!)).toMatchObject(serviceAccount);

    const removed = await request(app).delete('/api/v1/push-campaigns/firebase-key').set('Authorization', auth(admin)).expect(200);
    expect(removed.body.data).toMatchObject({ ready: false, uploaded: null });
    expect(isPushEnabled()).toBe(false);
  });
});
