import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { connectTestDb, disconnectTestDb, clearTestDb } from '../setup/testDb';
import { signAccessToken, AccessTokenPayload } from '../../src/lib/jwt';
import { UserModel } from '../../src/modules/users/users.model';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { NotificationModel, NotificationTemplateModel } from '../../src/modules/notifications/notificationTemplates.model';
import { PushCampaignModel } from '../../src/modules/notifications/pushCampaigns.model';
import { sendDuePushCampaigns } from '../../src/modules/notifications/pushCampaigns.service';
import { trigger } from '../../src/lib/notifications';
import type { SendPushResult } from '../../src/lib/pushAdapter';

// Firebase on, with sends recorded instead of going out.
const mockPush = { on: true };
const mockSendPush = jest.fn(async (_input: { tokens: string[] }): Promise<SendPushResult> => ({ successCount: 0, failureCount: 0, invalidTokens: [] }));
jest.mock('../../src/lib/pushAdapter', () => ({
  ...jest.requireActual('../../src/lib/pushAdapter'),
  isPushEnabled: () => mockPush.on,
  sendPush: (input: { tokens: string[] }) => mockSendPush(input),
}));
jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
// Field roles get no grants at all here: saving your own phone must not need one.
jest.mock('../../src/lib/permissionCache', () => ({
  getDataScope: (role: string) => (role === 'SUPER_ADMIN' ? 'ALL' : undefined),
}));

describe('Field app phones: every field role can save its phone and receive pushes', () => {
  jest.setTimeout(120000);
  const app = createApp();
  const auth = (actor: AccessTokenPayload) => 'Bearer ' + signAccessToken(actor);
  let admin: AccessTokenPayload;
  let mobile = 9100000000;

  const makeUser = async (role: string, extra: Record<string, unknown> = {}) => {
    mobile += 1;
    const user = await UserModel.create({ name: role, mobile: String(mobile), passwordHash: 'x', role, status: 'ACTIVE', ...extra });
    return { id: user.id as string, actor: { sub: user.id as string, role } as AccessTokenPayload };
  };
  const makeEmployee = (userId: string, fcmTokens: string[] = []) =>
    EmployeeModel.create({ userId, branchId: new Types.ObjectId(), employeeCode: `E${mobile}`, fcmTokens } as never);

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    mockPush.on = true;
    mockSendPush.mockReset();
    mockSendPush.mockImplementation(async (input) => ({ successCount: input.tokens.length, failureCount: 0, invalidTokens: [] }));
    admin = (await makeUser('SUPER_ADMIN')).actor;
  });

  it('saves a technician\'s phone without any employees.edit grant, and moves a shared phone to the new account', async () => {
    const tech = await makeUser('TECHNICIAN');
    await makeEmployee(tech.id);
    const otherTech = await makeUser('TECHNICIAN');
    await makeEmployee(otherTech.id, ['shared-phone']);
    const vendor = await makeUser('VENDOR_TECHNICIAN', { fcmTokens: ['shared-phone'] });

    const saved = await request(app).post('/api/v1/employees/me/fcm-token').set('Authorization', auth(tech.actor))
      .send({ token: 'shared-phone' }).expect(200);
    expect(saved.body.data.storedOn).toBe('EMPLOYEE');
    expect((await EmployeeModel.findOne({ userId: tech.id }).lean())?.fcmTokens).toEqual(['shared-phone']);
    expect((await EmployeeModel.findOne({ userId: otherTech.id }).lean())?.fcmTokens).toEqual([]);
    expect((await UserModel.findById(vendor.id).lean())?.fcmTokens).toEqual([]);

    await request(app).delete('/api/v1/employees/me/fcm-token').set('Authorization', auth(tech.actor))
      .send({ token: 'shared-phone' }).expect(200);
    expect((await EmployeeModel.findOne({ userId: tech.id }).lean())?.fcmTokens).toEqual([]);
  });

  it('keeps the phone of a technician with no Employee record, and admin messages reach it', async () => {
    const tech = await makeUser('TECHNICIAN');
    const saved = await request(app).post('/api/v1/employees/me/fcm-token').set('Authorization', auth(tech.actor))
      .send({ token: 'no-record-phone' }).expect(200);
    expect(saved.body.data.storedOn).toBe('USER');
    // The other endpoint lands in the same place, so the app can use either.
    const vendor = await makeUser('VENDOR_OWNER');
    await request(app).post('/api/v1/auth/me/fcm-token').set('Authorization', auth(vendor.actor))
      .send({ token: 'owner-phone' }).expect(200);

    const status = await request(app).get('/api/v1/push-campaigns/status').set('Authorization', auth(admin)).expect(200);
    expect(status.body.data.vendorApp).toEqual({ people: 2, devices: 2 });

    const due = await PushCampaignModel.create({ title: 'Safety first', body: 'Wear gloves', audience: 'VENDOR', status: 'SCHEDULED', scheduledAt: new Date(Date.now() - 1000), createdBy: admin.sub });
    expect(await sendDuePushCampaigns()).toBe(1);
    expect(mockSendPush).toHaveBeenCalledTimes(1);
    expect(mockSendPush.mock.calls[0][0].tokens.sort()).toEqual(['no-record-phone', 'owner-phone']);
    const sent = await PushCampaignModel.findById(due._id).lean();
    expect(sent?.stats).toMatchObject({ recipients: 2, devices: 2, delivered: 2, failed: 0 });
  });

  it('job alerts reach a technician whose phone was saved on their User before the Employee record existed', async () => {
    const tech = await makeUser('TECHNICIAN', { fcmTokens: ['user-phone'] });
    await makeEmployee(tech.id, ['employee-phone']);
    await NotificationTemplateModel.create({ triggerKey: 'FIELD_TEST_ALERT', channel: 'PUSH', bodyTemplate: 'New job assigned' });

    await trigger('FIELD_TEST_ALERT', { recipient: { userId: tech.id }, variables: {} });
    expect(mockSendPush).toHaveBeenCalledTimes(1);
    expect(mockSendPush.mock.calls[0][0].tokens.sort()).toEqual(['employee-phone', 'user-phone']);
    const row = await NotificationModel.findOne({ triggerKey: 'FIELD_TEST_ALERT' }).lean();
    expect(row?.status).toBe('SENT');
    expect(row?.audience).toBe('STAFF');
  });

  it('test button says plainly why a notification did or did not arrive', async () => {
    const tech = await makeUser('TECHNICIAN');
    await makeEmployee(tech.id);
    const test = (token?: string) => request(app).post('/api/v1/auth/me/test-push').set('Authorization', auth(tech.actor))
      .send(token ? { token } : {}).expect(200).then((r) => r.body.data);

    expect(await test('my-phone')).toMatchObject({ devices: 0, thisPhoneSaved: false, reason: expect.stringContaining('No phone is saved') });
    expect(mockSendPush).not.toHaveBeenCalled();

    await EmployeeModel.updateOne({ userId: tech.id }, { $set: { fcmTokens: ['my-phone'] } });
    expect(await test('my-phone')).toMatchObject({ devices: 1, thisPhoneSaved: true, delivered: 1, reason: null });

    mockSendPush.mockResolvedValueOnce({ successCount: 0, failureCount: 1, invalidTokens: [], errorCodes: ['messaging/sender-id-mismatch'] });
    expect((await test('my-phone')).reason).toContain('different Firebase project');

    mockSendPush.mockResolvedValueOnce({ successCount: 0, failureCount: 1, invalidTokens: ['my-phone'], errorCodes: ['messaging/registration-token-not-registered'] });
    expect((await test('my-phone')).reason).toContain('expired');
    expect((await EmployeeModel.findOne({ userId: tech.id }).lean())?.fcmTokens).toEqual([]);

    mockPush.on = false;
    expect((await test()).reason).toContain('Firebase key is not set');
  });
});
