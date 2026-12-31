import crypto from 'crypto';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { trigger } from '../../src/lib/notifications';
import { loadPermissionCache } from '../../src/lib/permissionCache';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import { financeMigrations } from '../../src/migrations/finance.migrations';
import { ActivityLogModel } from '../../src/modules/audit/activityLog.model';
import { RolePermissionModel } from '../../src/modules/config/rolePermissions.model';
import { NotificationModel, NotificationTemplateModel } from '../../src/modules/notifications/notificationTemplates.model';
import { sendDuePushCampaigns } from '../../src/modules/notifications/pushCampaigns.service';
import { cleanVariable, PARTNER_EVENTS, PartnerEvent } from '../../src/modules/partner-notifications/partnerMessages';
import { MAX_TRIES, notifyPartner, PartnerEventInput, sendDuePartnerMessages } from '../../src/modules/partner-notifications/partnerNotifications';
import { UserModel } from '../../src/modules/users/users.model';
import { connectTestDb, disconnectTestDb } from '../setup/testDb';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/realtime', () => ({ emitServiceRequestStatusChanged: jest.fn(), emitServiceRequestAssigned: jest.fn(), emitGateAccessChanged: jest.fn(), emitTechnicianLocationUpdated: jest.fn(), emitNotificationNew: jest.fn() }));

// The five WhatsApp messages to partners. The network is replaced in every
// test: nothing here can reach AiSensy.
describe('WhatsApp messages to partners', () => {
  jest.setTimeout(120000);
  const app = createApp();
  const aisensy = env.aisensy as unknown as { enabled: boolean; apiKey?: string; webhookSecret?: string; partnerCampaigns: Record<string, string | undefined> };
  const saved = { ...aisensy, partnerCampaigns: { ...aisensy.partnerCampaigns } };
  const network = jest.fn<Promise<Response>, [string, RequestInit]>();
  const realFetch = global.fetch;
  const admin = { sub: new Types.ObjectId().toString(), role: 'SUPER_ADMIN' } as AccessTokenPayload;
  const owner = { sub: new Types.ObjectId().toString(), role: 'VENDOR_OWNER', vendorId: new Types.ObjectId().toString() } as AccessTokenPayload;
  let mails = 0;

  const accepted = (id = `sub-${++mails}`) => new Response(JSON.stringify({ success: 'true', submitted_message_id: id }), { status: 200 });
  const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
  const as = (who: AccessTokenPayload) => {
    const auth = 'Bearer ' + signAccessToken(who);
    return {
      get: (url: string, query = {}) => request(app).get(`/api/v1${url}`).query(query).set('Authorization', auth),
      post: (url: string) => request(app).post(`/api/v1${url}`).set('Authorization', auth).send({}),
      patch: (url: string, body: object) => request(app).patch(`/api/v1${url}`).set('Authorization', auth).send(body),
    };
  };
  const event = (key: PartnerEvent, more: Partial<PartnerEventInput> = {}): PartnerEventInput => ({ event: key, applicationId: new Types.ObjectId().toString(), mobile: '9000012345', name: 'Asha Test', applicationNo: 'CCP-2026-000012', ...more });
  const only = async () => (await NotificationModel.find({ channel: 'WHATSAPP' }).lean())[0];
  const sentParams = (call = 0) => (JSON.parse(String(network.mock.calls[call][1].body)) as { templateParams: string[] }).templateParams;
  /** Time passes: the wait before the next try is over. */
  const waitIsOver = () => NotificationModel.updateMany({ 'outbox.nextTryAt': { $exists: true } }, { $set: { 'outbox.nextTryAt': new Date(Date.now() - 1000) } });

  beforeAll(async () => {
    await connectTestDb();
    await Promise.all([NotificationModel.init(), NotificationTemplateModel.init()]);
    global.fetch = network as unknown as typeof fetch;
  });
  afterAll(async () => {
    global.fetch = realFetch;
    Object.assign(aisensy, saved);
    await disconnectTestDb();
  });
  beforeEach(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
    jest.clearAllMocks();
    network.mockReset().mockImplementation(async () => accepted());
    Object.assign(aisensy, { enabled: true, apiKey: 'test-key-never-sent', webhookSecret: 'test-webhook-secret' });
    for (const key of PARTNER_EVENTS) aisensy.partnerCampaigns[key] = `test_${key.toLowerCase()}`;
    await RolePermissionModel.create([{ role: 'SUPER_ADMIN', module: 'config', action: 'manageSettings', dataScope: 'ALL' }, { role: 'VENDOR_OWNER', module: 'vendors', action: 'view', dataScope: 'VENDOR' }]);
    await loadPermissionCache();
    await UserModel.create([admin, owner].map((who, i) => ({ _id: who.sub, name: 'Test', mobile: `900000000${i}`, passwordHash: 'x', role: who.role, status: 'ACTIVE' })));
  });

  describe('once per event', () => {
    it('ten calls at the same moment and two servers sending make one message', async () => {
      const input = event('PARTNER_APPLICATION_APPROVED', { userId: new Types.ObjectId().toString() });
      await Promise.all(Array.from({ length: 10 }, () => notifyPartner(input)));
      expect(await NotificationModel.countDocuments()).toBe(1);
      expect(network).not.toHaveBeenCalled(); // the approval didn't wait for AiSensy
      await Promise.all([sendDuePartnerMessages(), sendDuePartnerMessages(), sendDuePartnerMessages()]);
      expect(network).toHaveBeenCalledTimes(1);
      await notifyPartner(input);
      await sendDuePartnerMessages();
      expect(network).toHaveBeenCalledTimes(1);
      expect(await only()).toMatchObject({ status: 'SENT', retryCount: 1, triggerKey: 'PARTNER_APPLICATION_APPROVED' });
      // The in-app copy goes with the one that was written down, to the login only.
      expect(trigger).toHaveBeenCalledTimes(1);
      expect(trigger).toHaveBeenCalledWith('PARTNER_APPLICATION_APPROVED', expect.objectContaining({ recipient: { userId: input.userId }, channels: ['IN_APP'] }));
    });

    it('a second request for documents is a new message; other events and applications are too', async () => {
      const first = event('PARTNER_DOCUMENTS_REQUIRED', { note: 'Bank passbook photo' });
      await notifyPartner(first);
      await notifyPartner({ ...first, attempt: 1 });
      await notifyPartner({ ...first, attempt: 2, note: 'Certificate' });
      await notifyPartner({ ...first, event: 'PARTNER_APPLICATION_APPROVED' });
      await notifyPartner(event('PARTNER_DOCUMENTS_REQUIRED'));
      expect(await sendDuePartnerMessages()).toBe(4);
      expect(network).toHaveBeenCalledTimes(4);
    });

    it('sends the campaign, the number and the blanks in the order of the approved text, in the scheduler’s own round', async () => {
      await notifyPartner(event('PARTNER_APPLICATION_REJECTED', { note: 'Photo is not clear.' }));
      await sendDuePushCampaigns();
      const [url, init] = network.mock.calls[0];
      expect(url).toContain('aisensy.com');
      expect(JSON.parse(String(init.body))).toMatchObject({ campaignName: 'test_partner_application_rejected', destination: '919000012345', userName: 'Asha Test', templateParams: ['Asha Test', 'CCP-2026-000012', 'Photo is not clear'] });
      expect((await only()).body).toContain('Reason: Photo is not clear.');
    });
  });

  describe('not set up', () => {
    it('without a campaign nothing is sent and the log says so; once the office enters the name it can be sent', async () => {
      aisensy.partnerCampaigns.PARTNER_APPLICATION_SUBMITTED = undefined;
      for (const migration of financeMigrations) await migration.up();
      await notifyPartner(event('PARTNER_APPLICATION_SUBMITTED'));
      expect(await sendDuePartnerMessages()).toBe(0);
      const row = await only();
      expect(row).toMatchObject({ status: 'NOT_CONFIGURED', failureReason: expect.stringContaining('No AiSensy campaign name') });

      const again = `/notification-templates/partner-messages/${String(row._id)}/send-again`;
      const refused = await as(admin).post(again).expect(409);
      expect(JSON.stringify(refused.body)).toContain('MESSAGE_NOT_CONFIGURED');

      const template = (await NotificationTemplateModel.findOne({ triggerKey: 'PARTNER_APPLICATION_SUBMITTED', channel: 'WHATSAPP' }))!;
      await as(admin).patch(`/notification-templates/${template.id}`, { campaignName: ' panel_name ' }).expect(200);
      const overview = (await as(admin).get('/notification-templates/partner-messages').expect(200)).body.data;
      expect(overview.messages[0]).toMatchObject({ event: 'PARTNER_APPLICATION_SUBMITTED', state: 'READY', campaignName: 'panel_name', source: 'PANEL', counts: { NOT_CONFIGURED: 1 } });
      expect(overview.messages[1]).toMatchObject({ state: 'READY', source: 'SERVER' });
      expect(JSON.stringify(overview)).not.toMatch(/approved by|test-key|test-webhook/i);

      await as(admin).post(again).expect(200);
      await as(admin).post(again).expect(409); // a second click changes nothing
      expect(await sendDuePartnerMessages()).toBe(1);
      expect(JSON.parse(String(network.mock.calls[0][1].body)).campaignName).toBe('panel_name');
      expect(await ActivityLogModel.countDocuments({ action: 'SEND_AGAIN', entityId: row._id })).toBe(1);

      // Clearing the name goes back to "not set up".
      await as(admin).patch(`/notification-templates/${template.id}`, { campaignName: '' }).expect(200);
      expect((await as(admin).get('/notification-templates/partner-messages')).body.data.messages[0].state).toBe('NO_CAMPAIGN');
    });

    it('WhatsApp off on the server, a message switched off, and a wrong number are each recorded, not sent', async () => {
      aisensy.enabled = false;
      await notifyPartner(event('PARTNER_APPLICATION_SUBMITTED'));
      expect(await only()).toMatchObject({ status: 'SKIPPED_INTEGRATION_DISABLED' });
      aisensy.enabled = true;
      await NotificationTemplateModel.create({ triggerKey: 'PARTNER_APPLICATION_APPROVED', channel: 'WHATSAPP', bodyTemplate: 'x', active: false });
      await notifyPartner(event('PARTNER_APPLICATION_APPROVED'));
      expect(await NotificationModel.findOne({ triggerKey: 'PARTNER_APPLICATION_APPROVED' }).lean()).toMatchObject({ status: 'NOT_CONFIGURED', failureReason: expect.stringContaining('switched off') });
      await notifyPartner(event('PARTNER_ACCOUNT_ACTIVATED', { mobile: '12' }));
      expect(await NotificationModel.findOne({ triggerKey: 'PARTNER_ACCOUNT_ACTIVATED' }).lean()).toMatchObject({ status: 'FAILED', failureReason: 'The mobile number is not valid' });
      await sendDuePartnerMessages();
      expect(network).not.toHaveBeenCalled();
    });

    it('the ready-made rows are added once and never replace what the office changed', async () => {
      const [migration] = financeMigrations;
      await NotificationTemplateModel.create({ triggerKey: 'PARTNER_ACCOUNT_ACTIVATED', channel: 'WHATSAPP', bodyTemplate: 'Office text', active: false, campaignName: 'mine' });
      expect(await migration.up()).toEqual({ added: 9 });
      expect(await migration.up()).toEqual({ added: 0 });
      expect(await NotificationTemplateModel.findOne({ triggerKey: 'PARTNER_ACCOUNT_ACTIVATED', channel: 'WHATSAPP' }).lean()).toMatchObject({ bodyTemplate: 'Office text', active: false, campaignName: 'mine' });
    });
  });

  describe('when sending fails', () => {
    it('waits longer each time, then sends; the wait is in the database, so a restart keeps it', async () => {
      network.mockImplementationOnce(async () => answer(503)).mockImplementationOnce(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); });
      await notifyPartner(event('PARTNER_ACCOUNT_ACTIVATED'));
      await sendDuePartnerMessages();
      const first = await only();
      expect(first).toMatchObject({ status: 'PENDING', retryCount: 1 });
      const firstWait = first.outbox!.nextTryAt!.getTime() - Date.now();
      expect(firstWait).toBeGreaterThan(30_000);
      expect(await sendDuePartnerMessages()).toBe(0); // too early
      await waitIsOver();
      await sendDuePartnerMessages();
      expect((await only()).outbox!.nextTryAt!.getTime() - Date.now()).toBeGreaterThan(firstWait);
      await waitIsOver();
      await sendDuePartnerMessages();
      const done = await only();
      expect(done).toMatchObject({ status: 'SENT', retryCount: 3 });
      expect(done.failureReason).toBeUndefined();
      expect(done.outbox!.tries.map((row) => row.sent)).toEqual([false, false, true]);
      expect(network).toHaveBeenCalledTimes(3);
    });

    it('gives up after the last try; the office can start it again', async () => {
      network.mockImplementation(async () => answer(500));
      await notifyPartner(event('PARTNER_ACCOUNT_ACTIVATED'));
      for (let i = 0; i < MAX_TRIES + 3; i += 1) { await sendDuePartnerMessages(); await waitIsOver(); }
      const row = await only();
      expect(network).toHaveBeenCalledTimes(MAX_TRIES);
      expect(row).toMatchObject({ status: 'FAILED', retryCount: MAX_TRIES });
      network.mockImplementation(async () => accepted());
      await as(admin).post(`/notification-templates/partner-messages/${String(row._id)}/send-again`).expect(200);
      await sendDuePartnerMessages();
      expect(await only()).toMatchObject({ status: 'SENT', retryCount: MAX_TRIES + 1 });
    });

    it('a clear "no" from AiSensy is not repeated, and the log shows why without the number', async () => {
      network.mockImplementation(async () => answer(406, { name: 'ERR406', errorMessage: 'Campaign is Not Live for 919000012345' }));
      await notifyPartner(event('PARTNER_ACCOUNT_ACTIVATED'));
      await sendDuePartnerMessages();
      await waitIsOver();
      await sendDuePartnerMessages();
      expect(network).toHaveBeenCalledTimes(1);
      expect(await only()).toMatchObject({ status: 'FAILED', failureReason: 'AiSensy: Campaign is Not Live for ••••' });
      // "success" comes as a word.
      network.mockImplementation(async () => answer(200, { success: 'false', message: 'No credits' }));
      await notifyPartner(event('PARTNER_APPLICATION_APPROVED'));
      await sendDuePartnerMessages();
      expect(await NotificationModel.findOne({ triggerKey: 'PARTNER_APPLICATION_APPROVED' }).lean()).toMatchObject({ status: 'FAILED', failureReason: 'AiSensy: No credits' });
    });

    it('never sends by itself again when it may already have gone out', async () => {
      network.mockImplementation(async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); });
      await notifyPartner(event('PARTNER_ACCOUNT_ACTIVATED'));
      await sendDuePartnerMessages();
      expect(await only()).toMatchObject({ status: 'FAILED', failureReason: expect.stringContaining('may have been sent') });

      // The server stopped while sending.
      await NotificationModel.deleteMany({});
      network.mockReset().mockImplementation(async () => accepted());
      await notifyPartner(event('PARTNER_ACCOUNT_ACTIVATED'));
      await NotificationModel.updateMany({}, { $set: { 'outbox.lockedUntil': new Date(Date.now() - 1000) } });
      expect(await sendDuePartnerMessages()).toBe(0);
      expect(network).not.toHaveBeenCalled();
      expect(await only()).toMatchObject({ status: 'FAILED', failureReason: expect.stringContaining('may have been sent') });
    });

    it('a problem while writing it down never reaches the approval', async () => {
      const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const broken = jest.spyOn(NotificationModel, 'create').mockRejectedValueOnce(new Error('database is away') as never);
      await expect(notifyPartner(event('PARTNER_APPLICATION_APPROVED'))).resolves.toBeUndefined();
      expect(JSON.stringify(quiet.mock.calls)).not.toContain('9000012345');
      broken.mockRestore();
      quiet.mockRestore();
    });
  });

  it('identity numbers, bank details, links and line breaks never get into a message', async () => {
    const note = 'Aadhaar 1234 5678 9012,\nPAN ABCDE1234F and pancard:ABCDE1234F\tGST 27ABCDE1234F1Z5 a/c 001122334455 IFSC HDFC0001234 upi asha@okbank call 98765 43210 see https://example.test/x?token=secret';
    for (const key of ['PARTNER_APPLICATION_REJECTED', 'PARTNER_DOCUMENTS_REQUIRED'] as const) await notifyPartner(event(key, { note, name: 'Asha\nTest\u2028ABCDE1234F' }));
    await sendDuePartnerMessages();
    expect(network).toHaveBeenCalledTimes(2);
    for (const call of [0, 1]) {
      const all = sentParams(call).join('|');
      expect(all).not.toMatch(/ABCDE1234F|1234 5678|001122334455|HDFC0001234|okbank|98765|token|https?:/i);
      expect(all).not.toMatch(/[\n\t\r\u2028]| {2,}/);
      expect(sentParams(call).every((value) => value.length > 0 && value.length <= 250)).toBe(true);
    }
    expect(JSON.stringify(await NotificationModel.find().lean())).not.toMatch(/ABCDE1234F|001122334455|HDFC0001234|token=secret/);
    expect(cleanVariable('reason', 'x'.repeat(900))).toHaveLength(250);
    expect(cleanVariable('reason', '  \n ')).toBe('please contact our office');
    expect(cleanVariable('applicationNo', undefined)).toBe('-');
    expect(cleanVariable('documents', 'आधार १२३४ ५६७८ ९०१२ और फोटो')).toBe('आधार (number removed) और फोटो');
    // Ordinary words, dates and amounts stay as typed.
    expect(cleanVariable('reason', 'Photo from 31-12-2026 is blurred, fee is Rs 1500')).toBe('Photo from 31-12-2026 is blurred, fee is Rs 1500');
  });

  describe('the log and delivery reports', () => {
    const report = (body: unknown, secret = 'test-webhook-secret') => request(app).post('/api/v1/webhooks/aisensy')
      .set('X-AiSensy-Signature', crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex')).send(body as object);
    const about = (id: string, status: string) => ({ topic: 'message.status.updated', data: { message: { submitted_message_id: id, status } } });

    it('believes only signed reports, and a message never goes back a step', async () => {
      network.mockImplementation(async () => accepted('sub-1'));
      await notifyPartner(event('PARTNER_ACCOUNT_ACTIVATED'));
      await sendDuePartnerMessages();
      await report(about('sub-1', 'READ'), 'wrong-secret').expect(401);
      await request(app).post('/api/v1/webhooks/aisensy').send(about('sub-1', 'READ')).expect(401);
      expect((await only()).status).toBe('SENT');
      expect((await report(about('other', 'READ')).expect(200)).body.data).toEqual({ updated: false });
      await report(about('sub-1', 'DELIVERED')).expect(200);
      expect((await only()).status).toBe('DELIVERED');
      await report(about('sub-1', 'READ')).expect(200);
      await report(about('sub-1', 'DELIVERED')).expect(200);
      await report(about('sub-1', 'FAILED')).expect(200);
      expect(await only()).toMatchObject({ status: 'READ', readAt: expect.any(Date), outbox: { deliveredAt: expect.any(Date) } });
      // Checked over the bytes as sent, so spacing we would write differently is fine.
      const spaced = JSON.stringify(about('other', 'READ'), null, 2);
      await request(app).post('/api/v1/webhooks/aisensy').set('Content-Type', 'application/json')
        .set('X-AiSensy-Signature', crypto.createHmac('sha256', 'test-webhook-secret').update(spaced).digest('hex')).send(spaced).expect(200);
      for (const odd of [{}, [], { data: null }, { data: { message: { id: { $gt: '' }, status: 'READ' } } }]) await report(odd).expect(200);
      aisensy.webhookSecret = undefined;
      await report(about('sub-1', 'READ')).expect(503);
    });

    it('shows a masked number, finds and filters, and is for settings staff only', async () => {
      await notifyPartner(event('PARTNER_APPLICATION_SUBMITTED'));
      await notifyPartner(event('PARTNER_APPLICATION_APPROVED', { name: 'Ravi Test', mobile: '9000055555', applicationNo: 'CCP-2026-000099' }));
      await sendDuePartnerMessages();
      const log = async (query = {}) => (await as(admin).get('/notification-templates/partner-messages/log', query).expect(200)).body;
      const all = await log();
      expect(all.meta.total).toBe(2);
      expect(JSON.stringify(all)).not.toMatch(/90000(12345|55555)/);
      expect(all.data[0]).toMatchObject({ mobile: '••••••5555', status: 'SENT', tries: 1, canSendAgain: false });
      expect((await log({ q: 'ravi' })).data).toHaveLength(1);
      expect((await log({ q: '2345' })).data).toHaveLength(1);
      expect((await log({ q: '000099', event: 'PARTNER_APPLICATION_SUBMITTED' })).data).toHaveLength(0);
      expect((await log({ status: 'FAILED' })).data).toHaveLength(0);
      const id = all.data[0].id;
      await as(owner).get('/notification-templates/partner-messages').expect(403);
      await as(owner).get('/notification-templates/partner-messages/log').expect(403);
      await as(owner).post(`/notification-templates/partner-messages/${id}/send-again`).expect(403);
      await as(admin).post(`/notification-templates/partner-messages/${id}/send-again`).expect(409);
      await as(admin).post('/notification-templates/partner-messages/not-an-id/send-again').expect(422);
    });

    it('the templates page can’t change anything but the text, the switch and the campaign', async () => {
      for (const migration of financeMigrations) await migration.up();
      const row = (await NotificationTemplateModel.findOne({ triggerKey: 'PARTNER_ACCOUNT_ACTIVATED', channel: 'IN_APP' }))!;
      await as(admin).patch(`/notification-templates/${row.id}`, { bodyTemplate: 'New text', triggerKey: 'HACK', variables: ['x'] }).expect(200);
      expect(await NotificationTemplateModel.findById(row.id).lean()).toMatchObject({ bodyTemplate: 'New text', triggerKey: 'PARTNER_ACCOUNT_ACTIVATED', variables: [] });
      await as(admin).patch(`/notification-templates/${row.id}`, { campaignName: 'x' }).expect(409);
      await as(admin).patch(`/notification-templates/${row.id}`, { bodyTemplate: ' ' }).expect(422);
      await as(owner).patch(`/notification-templates/${row.id}`, { active: false }).expect(403);
    });
  });
});
