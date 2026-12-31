import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../src/app';
import { clearTestDb } from '../setup/testDb';
import { signAccessToken, AccessTokenPayload } from '../../src/lib/jwt';
import { UserModel } from '../../src/modules/users/users.model';
import { VendorModel, VendorTechnicianModel } from '../../src/modules/vendors/vendors.model';
import { VendorInvoiceModel } from '../../src/modules/vendors/vendorFinance.model';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { BranchModel } from '../../src/modules/organization/organization.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { FieldLocationModel, VendorSignupModel } from '../../src/modules/vendor-app/vendorApp.model';
import { FileModel } from '../../src/modules/files/files.model';
import { HappyCallModel } from '../../src/modules/follow-up/happyCalls.model';
import { acceptWindowMinutes } from '../../src/lib/jobAcceptance';
import { trigger } from '../../src/lib/notifications';
import { assignServiceRequest } from '../../src/modules/service-requests/serviceRequests.service';

jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/statusEngine', () => ({ assertValidTransition: jest.fn(), getAllowedTransitions: () => [] }));
jest.mock('../../src/lib/permissionCache', () => ({
  getDataScope: (role: string) => (role === 'SUPER_ADMIN' ? 'ALL' : role.startsWith('VENDOR_') ? 'VENDOR' : role === 'TECHNICIAN' ? 'OWN' : undefined),
}));

describe('Vendor App: signups, KYC, live panel, suggestions, teams, settings', () => {
  jest.setTimeout(120000);
  const app = createApp();
  const auth = (actor: AccessTokenPayload) => 'Bearer ' + signAccessToken(actor);
  let admin: AccessTokenPayload;
  let n = 0;

  // Giving a job out is one transaction, which needs a replica set.
  let mongo: MongoMemoryReplSet;
  beforeAll(async () => { mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } }); await mongoose.connect(mongo.getUri()); });
  afterAll(async () => { await mongoose.disconnect(); await mongo?.stop(); });
  beforeEach(async () => {
    await clearTestDb();
    (trigger as jest.Mock).mockClear();
    admin = { sub: new Types.ObjectId().toString(), role: 'SUPER_ADMIN' };
    await UserModel.create({ _id: admin.sub, name: 'Admin', mobile: '9000000001', passwordHash: 'x', role: 'SUPER_ADMIN', status: 'ACTIVE' });
  });

  const signup = {
    companyName: 'Cool Breeze Services', contactName: 'Amit Verma', mobile: '9811122233', city: 'Noida',
    pinCodes: ['201301', '201304'], skills: ['AC repair', 'Fridge'], pan: 'abcde1234f',
  };

  it('takes a public partner request, refuses duplicates, and approval creates the vendor + owner login', async () => {
    await request(app).post('/api/v1/public/vendor-signups').send(signup).expect(201);
    await request(app).post('/api/v1/public/vendor-signups').send(signup).expect(409);
    await request(app).post('/api/v1/public/vendor-signups').send({ ...signup, mobile: '12345' }).expect(422);
    // Honeypot: looks fine to a bot, stores nothing.
    await request(app).post('/api/v1/public/vendor-signups').send({ ...signup, mobile: '9811122234', website: 'http://spam' }).expect(201);
    expect(await VendorSignupModel.countDocuments()).toBe(1);

    const list = await request(app).get('/api/v1/vendor-app/signups').set('Authorization', auth(admin)).expect(200);
    expect(list.body.meta.pending).toBe(1);
    const id = list.body.data[0]._id as string;
    expect(list.body.data[0].pan).toBe('ABCxxxxx4F'); // never in full on a list

    const approved = await request(app).patch(`/api/v1/vendor-app/signups/${id}/approve`).set('Authorization', auth(admin)).send({ commissionRate: 12 }).expect(200);
    const vendor = await VendorModel.findById(approved.body.data.vendorId).lean();
    expect(vendor).toMatchObject({ companyName: 'Cool Breeze Services', commissionRate: 12, active: true, pan: 'ABCDE1234F' });
    expect(vendor!.serviceAreas.pinCodes).toEqual(['201301', '201304']);
    const owner = await UserModel.findOne({ mobile: '9811122233' }).lean();
    expect(owner).toMatchObject({ role: 'VENDOR_OWNER', status: 'ACTIVE' });
    expect(owner!.vendorId!.toString()).toBe(vendor!._id.toString());

    // Second click is refused; the number now has a login so it cannot apply again.
    await request(app).patch(`/api/v1/vendor-app/signups/${id}/approve`).set('Authorization', auth(admin)).send({}).expect(409);
    await request(app).post('/api/v1/public/vendor-signups').send(signup).expect(409);
    expect(await VendorModel.countDocuments()).toBe(1);

    // A vendor login cannot open the office review screens.
    const ownerToken: AccessTokenPayload = { sub: owner!._id.toString(), role: 'VENDOR_OWNER', vendorId: vendor!._id.toString() };
    await request(app).get('/api/v1/vendor-app/signups').set('Authorization', auth(ownerToken)).expect((res) => expect([403, 404]).toContain(res.status));
  });

  it('rejects with a reason and keeps KYC honest: verify needs a value, edits reset to pending, docs stay private', async () => {
    await request(app).post('/api/v1/public/vendor-signups').send(signup).expect(201);
    const pending = await VendorSignupModel.findOne().lean();
    await request(app).patch(`/api/v1/vendor-app/signups/${pending!._id}/reject`).set('Authorization', auth(admin)).send({ note: '' }).expect(422);
    await request(app).patch(`/api/v1/vendor-app/signups/${pending!._id}/reject`).set('Authorization', auth(admin)).send({ note: 'Outside our area' }).expect(200);
    expect((await VendorSignupModel.findById(pending!._id).lean())!.status).toBe('REJECTED');

    const vendor = await VendorModel.create({ companyName: 'Fixit', commissionModel: 'FIXED', pan: 'ABCDE1234F' });
    const path = `/api/v1/vendors/${vendor.id}/kyc`;
    await request(app).patch(path).set('Authorization', auth(admin)).send({ item: 'bank', status: 'VERIFIED' }).expect(409);
    await request(app).patch(path).set('Authorization', auth(admin)).send({ item: 'pan', status: 'REJECTED' }).expect(409);
    await request(app).patch(path).set('Authorization', auth(admin)).send({ item: 'pan', status: 'VERIFIED' }).expect(200);

    const queue = await request(app).get('/api/v1/vendor-app/kyc?status=ALL').set('Authorization', auth(admin)).expect(200);
    const row = queue.body.data.items.find((r: { _id: string }) => r._id === vendor.id);
    expect(row.items.find((i: { item: string }) => i.item === 'pan').status).toBe('VERIFIED');
    expect(row.items.find((i: { item: string }) => i.item === 'gst').status).toBe('MISSING');

    // Changing the PAN after review sends it back for a fresh check.
    await request(app).patch(`/api/v1/vendors/${vendor.id}`).set('Authorization', auth(admin)).send({ pan: 'ZZZZZ9999Z' }).expect(200);
    expect((await VendorModel.findById(vendor._id).lean())!.kyc!.pan!.status).toBe('PENDING');

    await FileModel.create({ category: 'VENDOR_DOCUMENT', entityType: 'VENDOR_KYC', entityId: vendor._id, provider: 'LOCAL', key: 'k', url: '/u/pan.jpg', mimeType: 'image/jpeg', sizeBytes: 10, uploadedBy: admin.sub });
    const publicList = await request(app).get(`/api/v1/files?entityType=VENDOR_KYC&entityId=${vendor.id}`).expect(200);
    expect(publicList.body.data).toEqual([]);
    const detail = await request(app).get(path).set('Authorization', auth(admin)).expect(200);
    expect(detail.body.data.documents).toHaveLength(1);
  });

  // Checked by the office: work can be given to them.
  const partnerProfile = { businessCategories: ['HOME_REPAIR'], skillKeys: [], certificates: [], preferredPincodes: ['201301'], localities: [], workingDays: [], confirmedAt: new Date() };
  async function setupBranchJob() {
    const branch = await BranchModel.create({ name: 'Noida', code: 'NOI', coverage: { pinCodes: ['201301'] } });
    const user = await UserModel.create({ name: 'Rahul Tech', mobile: '9000000010', passwordHash: 'x', role: 'TECHNICIAN', status: 'ACTIVE', lastLoginAt: new Date() });
    const employee = await EmployeeModel.create({ userId: user._id, branchId: branch._id, skills: ['AC repair'], dailyCapacity: 4, partnerProfile });
    const vendor = await VendorModel.create({ companyName: 'Cool Fix', commissionModel: 'FIXED', serviceAreas: { pinCodes: ['201301'] }, partnerProfile });
    const techUser = await UserModel.create({ name: 'Vendor Tech', mobile: '9000000011', passwordHash: 'x', role: 'VENDOR_TECHNICIAN', status: 'ACTIVE', vendorId: vendor._id });
    await VendorTechnicianModel.create({ userId: techUser._id, vendorId: vendor._id });
    const sr = await ServiceRequestModel.create({
      number: `SR-VA-${++n}`, customerId: new Types.ObjectId(), serviceId: new Types.ObjectId(), source: 'ADMIN', createdBy: admin.sub,
      addressSnapshot: { line1: 'A-1', city: 'Noida', state: 'UP', pinCode: '201301', geo: { lat: 28.5708, lng: 77.3261 } },
      branchId: branch._id, status: 'ASSIGNED_TO_BRANCH',
    });
    return { branch, user, employee, vendor, techUser, sr };
  }

  it('ranks who to send, shows the live panel, and builds teams of employees + vendors', async () => {
    const { branch, user, employee, vendor, techUser, sr } = await setupBranchJob();
    await FieldLocationModel.create({ userId: user._id, geo: { lat: 28.5750, lng: 77.3300 }, at: new Date() });
    const rated = await ServiceRequestModel.create({
      number: `SR-VA-${++n}`, customerId: new Types.ObjectId(), serviceId: new Types.ObjectId(), source: 'ADMIN', createdBy: admin.sub,
      addressSnapshot: { line1: 'A-2', city: 'Noida', state: 'UP', pinCode: '201301' }, assigneeType: 'VENDOR', assigneeId: vendor._id, status: 'CLOSED',
    });
    await HappyCallModel.create({ serviceRequestId: rated._id, customerId: rated.customerId, customerSatisfaction: 4, status: 'COMPLETED', scheduledFor: new Date() }).catch(() => HappyCallModel.collection.insertOne({ serviceRequestId: rated._id, customerSatisfaction: 4 }));

    const s = await request(app).get(`/api/v1/service-requests/${sr.id}/dispatch-suggestions`).set('Authorization', auth(admin)).expect(200);
    expect(s.body.data.employees[0]).toMatchObject({ id: employee.id, name: 'Rahul Tech' });
    expect(s.body.data.employees[0].distanceKm).toBeLessThan(2);
    expect(s.body.data.vendors[0]).toMatchObject({ id: vendor.id, coversPin: true });
    expect(s.body.data.vendors[0].rating).toMatchObject({ avg: 4, count: 1 });

    const live = await request(app).get('/api/v1/vendor-app/live').set('Authorization', auth(admin)).expect(200);
    expect(live.body.data.summary.total).toBe(2);
    expect(live.body.data.items.find((r: { userId: string }) => r.userId === techUser.id).state).toBe('NOT_SIGNED_IN');
    expect(live.body.data.items.find((r: { userId: string }) => r.userId === user.id)).toMatchObject({ state: 'FREE', location: expect.objectContaining({ fresh: true }) });

    // Teams: employees from this branch + partner vendors; the lead must be a member.
    await request(app).post('/api/v1/teams').set('Authorization', auth(admin))
      .send({ branchId: branch.id, name: 'AC Squad', leadId: new Types.ObjectId().toString(), memberIds: [user.id], vendorIds: [vendor.id] }).expect(409);
    const team = await request(app).post('/api/v1/teams').set('Authorization', auth(admin))
      .send({ branchId: branch.id, name: 'AC Squad', leadId: user.id, memberIds: [user.id], vendorIds: [vendor.id] }).expect(201);
    expect((await EmployeeModel.findById(employee._id).lean())!.teamId!.toString()).toBe(team.body.data._id);

    const withTeam = await request(app).get(`/api/v1/service-requests/${sr.id}/dispatch-suggestions`).set('Authorization', auth(admin)).expect(200);
    expect(withTeam.body.data.teams[0]).toMatchObject({ name: 'AC Squad', members: [expect.objectContaining({ id: employee.id })], vendors: [expect.objectContaining({ id: vendor.id })] });

    // A team job alerts members and the partner vendor's owner — once each.
    const owner = await UserModel.create({ name: 'Owner', mobile: '9000000012', passwordHash: 'x', role: 'VENDOR_OWNER', status: 'ACTIVE', vendorId: vendor._id });
    await assignServiceRequest(sr.id, { assigneeType: 'TEAM', assigneeId: team.body.data._id, method: 'MANUAL' }, admin);
    const notified = (trigger as jest.Mock).mock.calls.filter((c) => c[0] === 'SERVICE_REQUEST_ASSIGNED').map((c) => c[1].recipient.userId);
    expect(notified.sort()).toEqual([user.id, owner.id].sort());

    // Removing a member clears their team link.
    await request(app).patch(`/api/v1/teams/${team.body.data._id}`).set('Authorization', auth(admin)).send({ memberIds: [], leadId: '' }).expect(200);
    expect((await EmployeeModel.findById(employee._id).lean())!.teamId).toBeUndefined();
  });

  it('tells a vendor about a direct job once, saves field locations, and bulk-approves invoices', async () => {
    const { vendor, sr, user } = await setupBranchJob();
    const owner = await UserModel.create({ name: 'Owner', mobile: '9000000013', passwordHash: 'x', role: 'VENDOR_OWNER', status: 'ACTIVE', vendorId: vendor._id });
    await assignServiceRequest(sr.id, { assigneeType: 'VENDOR', assigneeId: vendor.id, method: 'MANUAL' }, admin);
    const ownerAlerts = (trigger as jest.Mock).mock.calls.filter((c) => c[0] === 'SERVICE_REQUEST_ASSIGNED' && c[1].recipient.userId === owner.id);
    expect(ownerAlerts).toHaveLength(1);

    const tech: AccessTokenPayload = { sub: user.id, role: 'TECHNICIAN' };
    await request(app).post('/api/v1/me/location').set('Authorization', auth(tech)).send({ lat: 28.6, lng: 77.3 }).expect(200);
    await request(app).post('/api/v1/me/location').set('Authorization', auth(tech)).send({ lat: 0, lng: 0 }).expect(422);
    expect(await FieldLocationModel.countDocuments({ userId: user._id })).toBe(1);

    let k = 0;
    const inv = (status: string) => VendorInvoiceModel.create({
      number: `VI-T-${++k}`, vendorId: vendor._id, serviceRequestIds: [], amount: 90, status,
      commissionBreakup: { grossAmount: 100, commissionRate: 10, commissionAmount: 10, netPayable: 90 },
    });
    const a = await inv('PENDING');
    const b = await inv('PENDING');
    const c = await inv('PAID');
    const res = await request(app).post('/api/v1/vendor-invoices/bulk-approve').set('Authorization', auth(admin)).send({ ids: [a.id, b.id, c.id] }).expect(200);
    expect(res.body.data.approved.sort()).toEqual([a.id, b.id].sort());
    expect(res.body.data.failed).toEqual([expect.objectContaining({ id: c.id })]);
    expect(await VendorInvoiceModel.countDocuments({ status: 'APPROVED' })).toBe(2);
  });

  it('lets the office set the accept window and banners the app reads', async () => {
    await request(app).put('/api/v1/vendor-app/settings').set('Authorization', auth(admin))
      .send({ acceptMinutes: 25, supportPhone: '9876543210', banners: [{ tag: 'New', title: 'Diwali bonus', body: 'Finish 20 jobs', active: true }, { title: 'Hidden', active: false }] }).expect(200);
    expect(acceptWindowMinutes()).toBe(25);
    const tech: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'VENDOR_TECHNICIAN', vendorId: new Types.ObjectId().toString() };
    await UserModel.create({ _id: tech.sub, name: 'T', mobile: '9000000020', passwordHash: 'x', role: 'VENDOR_TECHNICIAN', status: 'ACTIVE', vendorId: tech.vendorId });
    const cfg = await request(app).get('/api/v1/vendor-app/config').set('Authorization', auth(tech)).expect(200);
    expect(cfg.body.data).toMatchObject({ acceptMinutes: 25, supportPhone: '9876543210' });
    expect(cfg.body.data.banners.map((b: { title: string }) => b.title)).toEqual(['Diwali bonus']);

    await request(app).put('/api/v1/vendor-app/settings').set('Authorization', auth(admin)).send({ acceptMinutes: null, signupsOpen: false }).expect(200);
    expect(acceptWindowMinutes()).toBe(15);
    await request(app).post('/api/v1/public/vendor-signups').send(signup).expect(409);
    const info = await request(app).get('/api/v1/public/vendor-app/info').expect(200);
    expect(info.body.data.signupsOpen).toBe(false);
  });
});
