import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { ActivityLogModel } from '../../src/modules/audit/activityLog.model';
import { SessionModel } from '../../src/modules/auth/sessions.model';
import { FileModel } from '../../src/modules/files/files.model';
import { VendorBankChangeModel } from '../../src/modules/onboarding/bankChange.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { UserModel } from '../../src/modules/users/users.model';
import { FieldLocationModel } from '../../src/modules/vendor-app/vendorApp.model';
import { VendorModel, VendorTechnicianModel } from '../../src/modules/vendors/vendors.model';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';
import { giveOtp, JPEG, newId, removeUploads, setUpBranch, setUpRights, setUpSkills, signedIn } from '../setup/partners';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/modules/partner-notifications/partnerNotifications', () => ({
  ...jest.requireActual('../../src/modules/partner-notifications/partnerNotifications'),
  notifyPartner: jest.fn(async () => undefined),
}));

type Person = Awaited<ReturnType<typeof signedIn>>;

describe('Vendor companies: who sees and changes what', () => {
  jest.setTimeout(120000);
  const app = createApp();
  const api = '/api/v1';
  let admin: Person; let finance: Person;
  let owner: Person; let manager: Person; let technician: Person; let stranger: Person;
  let mine: string; let theirs: string; let myTech: string; let theirTech: string;

  const account = { accountNumber: '123456789012', ifsc: 'HDFC0001234', accountHolderName: 'Cool Fix' };
  const next = { accountNumber: '9876 5432 1098', ifsc: 'icic0004321', accountHolderName: 'Cool Fix Pvt Ltd' };
  const profile = { businessCategories: ['HOME_APPLIANCES'], skillKeys: ['AC_SERVICE'], certificates: [], preferredPincodes: ['201301'], localities: [], workingDays: [], confirmedAt: new Date() };
  const codeOf = (res: request.Response) => res.body.errors?.[0]?.code;
  const get = (path: string, as: Person) => request(app).get(api + path).set(as.header);
  const patch = (path: string, as: Person, body: object) => request(app).patch(api + path).set(as.header).send(body);
  const post = (path: string, as: Person, body: object = {}) => request(app).post(api + path).set(as.header).send(body);

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    await setUpRights();
    await setUpSkills();
    [admin, finance] = [await signedIn('ADMIN'), await signedIn('FINANCE_EXECUTIVE')];
    const make = (companyName: string) => VendorModel.create({
      companyName, pan: 'ABCDE1234F', bankDetails: account, partnerProfile: profile, skills: ['AC servicing'], serviceAreas: { pinCodes: ['201301'] },
      commissionRate: 10, kyc: { bank: { status: 'VERIFIED', at: new Date() }, pan: { status: 'VERIFIED', at: new Date() } },
    });
    mine = (await make('Cool Fix')).id;
    theirs = (await make('Other Company')).id;
    owner = await signedIn('VENDOR_OWNER', { vendorId: mine });
    manager = await signedIn('VENDOR_MANAGER', { vendorId: mine });
    technician = await signedIn('VENDOR_TECHNICIAN', { vendorId: mine });
    stranger = await signedIn('VENDOR_TECHNICIAN', { vendorId: theirs });
    myTech = (await VendorTechnicianModel.create({ userId: technician.id, vendorId: mine })).id;
    theirTech = (await VendorTechnicianModel.create({ userId: stranger.id, vendorId: theirs })).id;
  });
  afterEach(removeUploads);

  it('shows a vendor only its own company, and nobody a full account number or PAN', async () => {
    for (const person of [owner, manager, technician]) {
      const list = await get('/vendors', person).expect(200);
      expect(list.body.data.map((v: { _id: string }) => v._id)).toEqual([mine]);
      await get(`/vendors/${theirs}`, person).expect((res) => expect([403, 404]).toContain(res.status));
      await get(`/vendors/${theirs}/technicians`, person).expect((res) => expect([403, 404]).toContain(res.status));
    }
    const forOwner = await get(`/vendors/${mine}`, owner).expect(200);
    expect(forOwner.body.data).toMatchObject({ pan: 'ABCxxxxx4F', bankDetails: { accountNumber: '••••9012', ifsc: 'HDFC0001234' } });
    expect((await get(`/vendors/${mine}`, manager).expect(200)).body.data.bankDetails).toBeUndefined();
    for (const person of [admin, finance, owner, manager, technician]) {
      for (const path of ['/vendors', `/vendors/${mine}`, `/vendors/${mine}/kyc`, '/vendor-app/kyc', '/vendor-app/bank-details', '/vendor-bank-changes']) {
        expect(JSON.stringify((await get(path, person)).body)).not.toMatch(/123456789012|ABCDE1234F/);
      }
    }
    expect((await get(`/vendors/${mine}/kyc/pan`, admin).expect(200)).body.data).toEqual({ pan: 'ABCDE1234F' });
    await get(`/vendors/${mine}/kyc/pan`, owner).expect(403);
    expect(await ActivityLogModel.countDocuments({ action: 'VENDOR_PAN_VIEWED' })).toBe(1);
  });

  it('keeps the owner away from what the office decides', async () => {
    for (const body of [{ active: true }, { commissionRate: 0 }, { companyName: 'New name' }, { bankDetails: { ...account, accountNumber: '111122223333' } }, { servicesOffered: [newId()] }]) {
      await patch(`/vendors/${mine}`, owner, body).expect(403);
    }
    await patch(`/vendors/${theirs}`, owner, { skills: ['x'] }).expect(404);
    await patch(`/vendors/${mine}`, technician, { skills: ['x'] }).expect(403);

    // Own profile: yes, within the categories the office approved.
    const saved = await patch(`/vendors/${mine}`, owner, { partnerProfile: { skillKeys: ['AC_SERVICE', 'FRIDGE_REPAIR'], preferredPincodes: ['201301', '201304'], workingDays: [1, 2] } }).expect(200);
    expect(saved.body.data).toMatchObject({ skills: ['AC servicing', 'Refrigerator repair'], serviceAreas: { pinCodes: ['201301', '201304'] } });
    expect(codeOf(await patch(`/vendors/${mine}`, owner, { partnerProfile: { businessCategories: ['HOME_APPLIANCES', 'PEST_CONTROL'] } }).expect(422))).toBe('CATEGORY_NOT_APPROVED');
    // Nor through the older skills field.
    await patch(`/vendors/${mine}`, owner, { skills: ['AC servicing', 'Termite treatment'] }).expect(200);
    expect((await VendorModel.findById(mine).lean())!.partnerProfile).toMatchObject({ businessCategories: ['HOME_APPLIANCES'], skillKeys: ['AC_SERVICE'] });
    // The office may.
    await patch(`/vendors/${mine}`, admin, { partnerProfile: { businessCategories: ['HOME_APPLIANCES', 'PEST_CONTROL'], skillKeys: ['TERMITE'] } }).expect(200);
  });

  it('lets the owner manage only the own team', async () => {
    await patch(`/vendors/${mine}/technicians/${theirTech}`, owner, { active: false }).expect(404);
    await patch(`/vendors/${theirs}/technicians/${theirTech}`, owner, { active: false }).expect(404);
    expect((await VendorTechnicianModel.findById(theirTech).lean())!.active).toBe(true);
    await patch(`/vendors/${mine}/technicians/${myTech}`, technician, { active: false }).expect(403);
    await post(`/vendors/${mine}/technicians/invite`, technician, { name: 'Friend', mobile: '9811100001' }).expect(403);

    const saved = await patch(`/vendors/${mine}/technicians/${myTech}`, manager, { partnerProfile: { ...profile, confirmedAt: undefined, certificates: [{ name: 'AC course', skillKey: 'AC_SERVICE', status: 'VERIFIED' }] } }).expect(200);
    // Only the office can say a certificate is checked.
    expect(saved.body.data.partnerProfile.certificates[0].status).toBe('PENDING');
    expect(saved.body.data).toMatchObject({ skills: ['AC servicing'], vendorApp: { canSignIn: true } });
    expect(codeOf(await patch(`/vendors/${mine}/technicians/${myTech}`, owner, { partnerProfile: { businessCategories: ['PEST_CONTROL'] } }).expect(422))).toBe('CATEGORY_NOT_APPROVED');

    // Nobody can pull another company's or an office login into the team.
    for (const userId of [stranger.id, admin.id, newId()]) expect(codeOf(await post(`/vendors/${mine}/technicians`, owner, { userId }).expect(422))).toBe('NOT_A_TECHNICIAN');
    expect(codeOf(await post(`/vendors/${mine}/technicians/invite`, owner, { name: 'Taken', mobile: stranger.user.mobile }).expect(409))).toBe('MOBILE_IN_USE');

    const added = await post(`/vendors/${mine}/technicians/invite`, owner, { name: 'New Person', mobile: '+91 98111 00002', skills: ['AC servicing'] }).expect(201);
    expect(added.body.data).toMatchObject({ userId: { mobile: '9811100002', role: 'VENDOR_TECHNICIAN' }, partnerProfile: { skillKeys: ['AC_SERVICE'] } });
  });

  it('signs a switched-off technician out and says which jobs are left', async () => {
    await SessionModel.create({ userId: technician.id, refreshTokenHash: 'x', expiresAt: new Date(Date.now() + 1e6) });
    await ServiceRequestModel.create({ number: 'SR-1', customerId: newId(), serviceId: newId(), source: 'ADMIN', createdBy: admin.id, addressSnapshot: { line1: 'A', city: 'Noida', state: 'UP', pinCode: '201301' }, status: 'ACCEPTED', assigneeType: 'VENDOR', assigneeId: mine, vendorTechnicianUserId: technician.id });
    const off = await patch(`/vendors/${mine}/technicians/${myTech}`, owner, { active: false }).expect(200);
    expect(off.body.message).toContain('1 open job');
    expect(await SessionModel.countDocuments({ userId: technician.id, revokedAt: { $exists: false } })).toBe(0);
    const company = await patch(`/vendors/${mine}`, admin, { active: false }).expect(200);
    expect(company.body.message).toContain('1 open job');
    expect(company.body.data.logins.map((l: { vendorApp: { code: string } }) => l.vendorApp.code)).toEqual(['ACCOUNT_INACTIVE', 'ACCOUNT_INACTIVE']);
  });

  it('adds a company together with the login of its owner, or neither', async () => {
    const made = await post('/vendors', admin, { companyName: 'New Partner', ownerLogin: { name: 'Neha', mobile: '09811100003' }, partnerProfile: { businessCategories: ['HOME_APPLIANCES'], skillKeys: ['AC_SERVICE'], preferredPincodes: ['201301'] } }).expect(201);
    expect(made.body.data).toMatchObject({ skills: ['AC servicing'], serviceAreas: { pinCodes: ['201301'] }, logins: [{ name: 'Neha', mobile: '9811100003', role: 'VENDOR_OWNER', vendorApp: { canSignIn: true } }] });
    expect(codeOf(await post('/vendors', admin, { companyName: 'Second', ownerLogin: { name: 'Neha', mobile: '9811100003' } }).expect(409))).toBe('MOBILE_IN_USE');
    expect(await VendorModel.countDocuments({ companyName: 'Second' })).toBe(0);
    await post('/vendors', owner, { companyName: 'Mine too' }).expect(403);
  });

  it('deletes only a company nobody worked with, and only by a Super Admin', async () => {
    const boss = await signedIn('SUPER_ADMIN');
    expect(codeOf(await request(app).delete(`${api}/vendors/${mine}`).set(boss.header).expect(409))).toBe('VENDOR_IN_USE');
    const unused = (await VendorModel.create({ companyName: 'Typo' })).id;
    await request(app).delete(`${api}/vendors/${unused}`).set(boss.header).expect(200);
    expect(await VendorModel.countDocuments({ _id: mine })).toBe(1);
    await request(app).delete(`${api}/vendors/${mine}`).set(admin.header).expect(403);
  });

  describe('bank details', () => {
    const ask = async (as = owner, body: object = next) => {
      await giveOtp(owner.user.mobile, 'BANK_CHANGE');
      return post('/vendor-app/bank-details', as, { ...body, otp: '123456' });
    };

    it('only opens for the owner', async () => {
      for (const person of [manager, technician, stranger, admin]) {
        await get('/vendor-app/bank-details', person).expect(403);
        await post('/vendor-app/bank-details/otp', person).expect(403);
        await post('/vendor-app/bank-details', person, { ...next, otp: '123456' }).expect(403);
      }
      for (const person of [owner, manager, technician]) await get('/vendor-bank-changes', person).expect(403);
      expect((await get('/vendor-app/bank-details', owner).expect(200)).body.data).toEqual({
        current: { accountNumber: '••••9012', ifsc: 'HDFC0001234', accountHolderName: 'Cool Fix', status: 'VERIFIED' }, pending: null, rejected: null, otpMobile: `••••••${owner.user.mobile.slice(-4)}`,
      });
    });

    it('needs the code sent for this purpose, and five wrong ones end it', async () => {
      await giveOtp(owner.user.mobile, 'LOGIN');
      const send = (otp: string) => post('/vendor-app/bank-details', owner, { ...next, otp });
      expect(codeOf(await send('123456').expect(422))).toBe('OTP_EXPIRED');
      await post('/vendor-app/bank-details/otp', owner).expect(200);
      await giveOtp(owner.user.mobile, 'BANK_CHANGE');
      for (let i = 0; i < 5; i += 1) expect(codeOf(await send('000000').expect(422))).toBe('OTP_WRONG');
      expect(codeOf(await send('123456').expect(422))).toBe('OTP_TOO_MANY');
      expect(await VendorBankChangeModel.countDocuments()).toBe(0);
    });

    it('keeps the old account until finance approves', async () => {
      const sent = await (await ask()).body.data;
      expect(sent).toMatchObject({ current: { accountNumber: '••••9012' }, pending: { accountNumber: '••••1098', ifsc: 'ICIC0004321' } });
      expect((await VendorModel.findById(mine).lean())!.bankDetails).toMatchObject(account);
      expect(JSON.stringify(await VendorBankChangeModel.collection.find().toArray())).not.toContain('987654321098');
      // The code is used up.
      expect(codeOf(await post('/vendor-app/bank-details', owner, { ...next, accountHolderName: 'Other', otp: '123456' }).expect(422))).toBe('OTP_EXPIRED');

      const list = await get('/vendor-bank-changes?status=PENDING', finance).expect(200);
      expect(list.body.data[0]).toMatchObject({ vendor: { companyName: 'Cool Fix' }, accountNumber: '••••1098', previous: { accountNumber: '••••9012' }, source: 'PARTNER' });
      const id = list.body.data[0]._id as string;
      expect((await get(`/vendor-bank-changes/${id}/reveal`, finance).expect(200)).body.data.accountNumber).toBe('987654321098');
      expect((await get(`/vendor-bank-changes/${mine}/reveal`, finance).expect(200)).body.data.accountNumber).toBe('123456789012');
      expect(await ActivityLogModel.countDocuments({ action: 'VENDOR_BANK_ACCOUNT_VIEWED', entityId: new Types.ObjectId(mine) })).toBe(2);
      await get(`/vendor-bank-changes/${id}/reveal`, owner).expect(403);

      await post(`/vendor-bank-changes/${id}/approve`, owner).expect(403);
      await post(`/vendor-bank-changes/${id}/approve`, finance).expect(200);
      expect((await VendorModel.findById(mine).lean())).toMatchObject({ bankDetails: { accountNumber: '987654321098', ifsc: 'ICIC0004321' }, kyc: { bank: { status: 'VERIFIED' } } });
      expect(codeOf(await post(`/vendor-bank-changes/${id}/approve`, finance).expect(409))).toBe('BANK_CHANGE_REVIEWED');
      const logs = JSON.stringify(await ActivityLogModel.find().lean());
      expect(logs).not.toMatch(/987654321098|123456789012/);
    });

    it('tells the owner why it was rejected, and a newer request replaces a waiting one', async () => {
      await ask();
      await ask(owner, { ...next, accountNumber: '555566667777' });
      expect(await VendorBankChangeModel.countDocuments({ vendorId: mine, status: 'PENDING' })).toBe(1);
      const { id } = (await VendorBankChangeModel.findOne({ status: 'PENDING' }))!;
      await post(`/vendor-bank-changes/${id}/reject`, finance, { note: '' }).expect(422);
      await post(`/vendor-bank-changes/${id}/reject`, finance, { note: 'Name does not match the cheque' }).expect(200);
      expect((await get('/vendor-app/bank-details', owner).expect(200)).body.data).toMatchObject({ current: { accountNumber: '••••9012' }, pending: null, rejected: { accountNumber: '••••7777', note: 'Name does not match the cheque' } });
      expect(codeOf(await ask(owner, account))).toBe('BANK_DETAILS_SAME');
    });

    it('takes the vendor form of the office: masked = unchanged, a real change needs a new check', async () => {
      await patch(`/vendors/${mine}`, admin, { gst: '', pan: 'ABCxxxxx4F', bankDetails: { ...account, accountNumber: '••••9012' } }).expect(200);
      expect(await VendorModel.findById(mine).lean()).toMatchObject({ pan: 'ABCDE1234F', bankDetails: account, kyc: { bank: { status: 'VERIFIED' }, pan: { status: 'VERIFIED' } } });
      expect(await VendorBankChangeModel.countDocuments()).toBe(0);
      await patch(`/vendors/${mine}`, admin, { bankDetails: { ...account, accountNumber: '111122223333' } }).expect(200);
      expect(await VendorModel.findById(mine).lean()).toMatchObject({ bankDetails: { accountNumber: '111122223333' }, kyc: { bank: { status: 'PENDING' } } });
      expect(await VendorBankChangeModel.findOne().lean()).toMatchObject({ status: 'APPROVED', source: 'OFFICE' });
    });
  });

  it('keeps the papers of a company inside the company and the office', async () => {
    const upload = await request(app).post(`${api}/files/upload`).set(owner.header).field({ category: 'VENDOR_DOCUMENT', entityType: 'VENDOR_KYC', entityId: mine }).attach('file', JPEG, 'pan.jpg').expect(201);
    const content = `/files/${upload.body.data._id}/content`;
    await get(content, owner).expect(200);
    await get(content, admin).expect(200);
    const otherOwner = await signedIn('VENDOR_OWNER', { vendorId: theirs });
    for (const person of [otherOwner, technician, stranger, finance]) await get(content, person).expect(404);
    await request(app).post(`${api}/files/upload`).set(otherOwner.header).field({ category: 'VENDOR_DOCUMENT', entityType: 'VENDOR_KYC', entityId: mine }).attach('file', JPEG, 'pan.jpg').expect(403);
    // Someone else's paper can't be named in a form either.
    await patch(`/vendors/${theirs}`, otherOwner, { partnerProfile: { certificates: [{ name: 'Stolen', fileId: upload.body.data._id }] } }).expect(422);
    expect((await FileModel.findById(upload.body.data._id).lean())!.entityId.toString()).toBe(mine);
  });

  it('shows on the live screen who is live, last seen or unavailable', async () => {
    const { branch } = await setUpBranch();
    await UserModel.updateMany({ _id: { $in: [technician.id, stranger.id] } }, { $set: { lastLoginAt: new Date() } });
    await FieldLocationModel.create({ userId: technician.id, geo: { lat: 28.5, lng: 77.3 }, at: new Date(Date.now() - 60_000) });
    await FieldLocationModel.create({ userId: stranger.id, geo: { lat: 28.5, lng: 77.3 }, at: new Date(Date.now() - 3 * 3600_000) });
    const { user } = await signedIn('TECHNICIAN', { branchId: branch._id });
    const { EmployeeModel } = await import('../../src/modules/employees/employees.model');
    await EmployeeModel.create({ userId: user._id, branchId: branch._id });
    const live = (await get('/vendor-app/live', admin).expect(200)).body.data;
    const signal = Object.fromEntries(live.items.map((r: { userId: string; signal: string }) => [r.userId, r.signal]));
    expect(signal).toEqual({ [technician.id]: 'LIVE', [stranger.id]: 'STALE', [user.id]: 'UNAVAILABLE' });
    expect(live.summary).toMatchObject({ live: 1, stale: 1, unavailable: 1 });
    expect(live.items.find((r: { userId: string }) => r.userId === stranger.id).lastSeenAt).toBeTruthy();
  });
});
