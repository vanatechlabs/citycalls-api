import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { ActivityLogModel } from '../../src/modules/audit/activityLog.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { FileModel } from '../../src/modules/files/files.model';
import { clearOldApplicantFiles } from '../../src/modules/files/privateFiles';
import { notifyPartner } from '../../src/modules/partner-notifications/partnerNotifications';
import { UserModel } from '../../src/modules/users/users.model';
import { VendorSignupModel } from '../../src/modules/vendor-app/vendorApp.model';
import { VendorModel } from '../../src/modules/vendors/vendors.model';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';
import { JPEG, newId, PDF, removeUploads, setUpBranch, setUpRights, setUpSkills, signedIn } from '../setup/partners';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/modules/partner-notifications/partnerNotifications', () => ({
  ...jest.requireActual('../../src/modules/partner-notifications/partnerNotifications'),
  notifyPartner: jest.fn(async () => undefined),
}));
// All requests of a test come from one address.
jest.mock('../../src/middleware/rateLimit.middleware', () => new Proxy({ __esModule: true }, {
  get: (target, key) => (key in target ? target[key as never] : (_req: unknown, _res: unknown, next: () => void) => next()),
}));

describe('Applying to join, and the review by the office', () => {
  jest.setTimeout(120000);
  const app = createApp();
  let admin: Awaited<ReturnType<typeof signedIn>>;
  let place: Awaited<ReturnType<typeof setUpBranch>>;

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    (notifyPartner as jest.Mock).mockClear();
    await setUpRights();
    await setUpSkills();
    admin = await signedIn('ADMIN');
    place = await setUpBranch();
  });
  afterEach(removeUploads);

  /** What the released app sends. */
  const oldRequest = { companyName: 'Cool Breeze', contactName: 'Amit Verma', mobile: '9811122233', city: 'Noida', pinCodes: ['201301'], skills: ['Refrigerator repair', 'Geyser'] };
  const profile = {
    businessCategories: ['HOME_APPLIANCES'], skillKeys: ['AC_SERVICE'], preferredPincodes: ['201301', '201304'],
    localities: [{ pincode: '201301', name: 'Sector 18' }], workingDays: [1, 2, 3, 4, 5], workingHours: { start: '09:00', end: '18:00' },
    certificates: [{ name: 'AC diploma', skillKey: 'AC_SERVICE', expiresAt: '2030-01-31' }],
  };
  const person = {
    contactName: 'Ravi Kumar', mobile: '+91 98111 22244', email: 'Ravi@Example.com', city: 'Noida', exactAddress: 'Flat 4, Green Park, Sector 18', pincode: '201301', district: 'Gautam Buddha Nagar', state: 'Uttar Pradesh',
    pan: 'abcde1234f', aadhaarLast4: '4321', experienceYears: 6, pinCodes: ['201301', '201304'], skills: ['AC servicing'], partnerProfile: profile,
  };
  const vendor = { ...person, partnerType: 'VENDOR', companyName: 'Ravi Services', gst: '09ABCDE1234F1Z5', teamSize: 4 };
  const employee = { ...person, partnerType: 'EMPLOYEE' };

  const apply = (body: object) => request(app).post('/api/v1/public/vendor-signups').send(body);
  const review = (id: unknown, action: string, body: object = {}, as = admin) => request(app).patch(`/api/v1/vendor-app/signups/${id}/${action}`).set(as.header).send(body);
  const upload = async (buffer = JPEG, name = 'paper.jpg') => (await request(app).post('/api/v1/public/vendor-signups/documents').attach('file', buffer, name).expect(201)).body.data.uploadId as string;
  const events = () => (notifyPartner as jest.Mock).mock.calls.map((c) => c[0].event);
  const codeOf = (res: request.Response) => res.body.errors?.[0]?.code;

  it('accepts a request of the released app unchanged and shows it in the same list', async () => {
    const sent = await apply(oldRequest).expect(201);
    expect(sent.body.data).toEqual({ received: true, applicationNo: expect.stringMatching(/^PA-[2-9A-HJ-NP-Z]{8}$/) });
    const saved = await VendorSignupModel.findOne().lean();
    expect(saved).toMatchObject({ ...oldRequest, status: 'PENDING' });
    expect(saved!.partnerProfile).toBeUndefined();

    // One saved before both kinds existed has no type and no number.
    await VendorSignupModel.collection.insertOne({ companyName: 'Old One', contactName: 'Old', mobile: '9811122000', city: 'Delhi', pinCodes: ['110001'], skills: ['AC'], pan: 'ZZZZZ9999Z', status: 'PENDING', createdAt: new Date(), updatedAt: new Date() });
    await apply(employee).expect(201);
    const list = await request(app).get('/api/v1/vendor-app/signups?partnerType=VENDOR').set(admin.header).expect(200);
    expect(list.body.data.map((s: { companyName: string }) => s.companyName).sort()).toEqual(['Cool Breeze', 'Old One']);
    expect(list.body.data.find((s: { companyName: string }) => s.companyName === 'Old One')).toMatchObject({ partnerType: 'VENDOR', pan: 'ZZZxxxxx9Z' });
    expect(list.body.meta).toMatchObject({ pending: 3, pendingVendors: 2, pendingEmployees: 1 });

    // Approving an old request: its skills and pincodes become the profile, marked as not confirmed by a person.
    const approved = await review(saved!._id, 'approve').expect(200);
    const made = (await VendorModel.findById(approved.body.data.vendorId).lean())!;
    expect(made.partnerProfile).toMatchObject({ skillKeys: ['FRIDGE_REPAIR'], businessCategories: ['HOME_APPLIANCES'], preferredPincodes: ['201301'] });
    expect(made.partnerProfile!.confirmedAt).toBeUndefined();
    expect(made.skills).toEqual(['Refrigerator repair', 'Geyser']);
  });

  it('asks a vendor for an email and a business name, and an employee for neither', async () => {
    expect((await apply({ ...vendor, email: '' }).expect(422)).body.errors[0].field).toBe('email');
    expect((await apply({ ...vendor, companyName: '' }).expect(422)).body.errors[0].field).toBe('companyName');
    expect((await apply({ ...employee, partnerProfile: { ...profile, skillKeys: ['TERMITE'] } }).expect(422)).body.errors[0].field).toMatch(/skill/i);
    await apply({ ...employee, email: '' }).expect(201);
    expect(codeOf(await apply(employee).expect(409))).toBe('SIGNUP_PENDING');
  });

  it('never stores the PAN as text, nor more than four digits of the Aadhaar', async () => {
    await apply({ ...employee, aadhaarLast4: '123412341234' }).expect(422);
    await apply({ ...employee, aadhaarNumber: '123412341234' }).expect(201);
    const raw = JSON.stringify(await VendorSignupModel.collection.findOne({}));
    expect(raw).not.toContain('ABCDE1234F');
    expect(raw).not.toContain('123412341234');
    const id = (await VendorSignupModel.findOne())!.id;
    const detail = await request(app).get(`/api/v1/vendor-app/signups/${id}`).set(admin.header).expect(200);
    expect(detail.body.data.identity).toMatchObject({ panMasked: 'ABCxxxxx4F', aadhaarLast4: '4321' });
    expect(JSON.stringify(detail.body)).not.toMatch(/panSealed|ABCDE1234F/);
  });

  it('approves a vendor: company, owner login, profile and papers in one step', async () => {
    const [pan, certificate] = [await upload(), await upload(PDF, 'diploma.pdf')];
    const sent = await apply({ ...vendor, documents: [{ kind: 'PAN', uploadId: pan }, { kind: 'CERTIFICATE', name: 'AC diploma', uploadId: certificate }] }).expect(201);
    const signup = (await VendorSignupModel.findOne())!;
    const detail = await request(app).get(`/api/v1/vendor-app/signups/${signup.id}`).set(admin.header).expect(200);
    expect(detail.body.data.documents).toEqual([expect.objectContaining({ kind: 'PAN', mimeType: 'image/jpeg', available: true }), expect.objectContaining({ kind: 'CERTIFICATE', mimeType: 'application/pdf' })]);

    const approved = await review(signup.id, 'approve', { commissionRate: 15 }).expect(200);
    const made = (await VendorModel.findById(approved.body.data.vendorId).lean())!;
    expect(made).toMatchObject({ companyName: 'Ravi Services', commissionRate: 15, pan: 'ABCDE1234F', gst: '09ABCDE1234F1Z5', serviceAreas: { pinCodes: ['201301', '201304'] } });
    expect(made.partnerProfile).toMatchObject({ businessCategories: ['HOME_APPLIANCES'], skillKeys: ['AC_SERVICE'], experienceYears: 6, workingHours: { start: '09:00', end: '18:00' } });
    expect(made.partnerProfile!.certificates[0]).toMatchObject({ name: 'AC diploma', status: 'PENDING', fileId: detail.body.data.documents[1].fileId && new Types.ObjectId(detail.body.data.documents[1].fileId as string) });
    expect(await UserModel.findOne({ mobile: '9811122244' }).lean()).toMatchObject({ role: 'VENDOR_OWNER', vendorId: made._id, email: 'ravi@example.com' });
    expect(await FileModel.countDocuments({ entityType: 'VENDOR_KYC', entityId: made._id })).toBe(2);
    expect(JSON.stringify(approved.body)).not.toMatch(/ABCDE1234F"|panSealed/);

    expect(events()).toEqual(['PARTNER_APPLICATION_SUBMITTED', 'PARTNER_APPLICATION_APPROVED', 'PARTNER_ACCOUNT_ACTIVATED']);
    expect((notifyPartner as jest.Mock).mock.calls[1][0]).toMatchObject({ applicationId: signup.id, applicationNo: sent.body.data.applicationNo, mobile: '9811122244', name: 'Ravi Kumar' });
    expect(codeOf(await review(signup.id, 'approve').expect(409))).toBe('SIGNUP_REVIEWED');
    expect(events()).toHaveLength(3);
  });

  it('approves an employee: login, employee record, branch, photo and papers in one step', async () => {
    await apply({ ...employee, documents: [{ kind: 'PHOTO', uploadId: await upload() }, { kind: 'AADHAAR', uploadId: await upload(PDF, 'a.pdf') }] }).expect(201);
    const signup = (await VendorSignupModel.findOne())!;
    expect((await review(signup.id, 'approve').expect(422)).body.errors[0].field).toBe('branchId');
    const approved = await review(signup.id, 'approve', { branchId: place.branch.id, teamId: place.team.id }).expect(200);
    const made = (await EmployeeModel.findById(approved.body.data.employeeId).select('+identity +identity.panSealed').lean())!;
    expect(made).toMatchObject({ branchId: place.branch._id, teamId: place.team._id, exactAddress: person.exactAddress, city: 'Noida', skills: ['AC servicing'] });
    expect(made.partnerProfile!.confirmedAt).toBeInstanceOf(Date);
    expect(made.identity).toMatchObject({ panMasked: 'ABCxxxxx4F', aadhaarLast4: '4321', aadhaarFileId: expect.any(Types.ObjectId) });
    expect(made.identity!.panSealed).toBeTruthy();
    expect(await UserModel.findById(made.userId).lean()).toMatchObject({ role: 'TECHNICIAN', mobile: '9811122244', branchId: place.branch._id });
    expect(await FileModel.countDocuments({ entityType: 'EMPLOYEE_KYC', entityId: made._id })).toBe(2);
    // The public photo is a copy; the paper itself stays private.
    expect(await FileModel.findById(made.profilePhotoFileId).lean()).toMatchObject({ entityType: 'EMPLOYEE_PHOTO', category: 'PROFILE_IMAGE' });
    expect(events()).toEqual(['PARTNER_APPLICATION_SUBMITTED', 'PARTNER_ACCOUNT_ACTIVATED', 'PARTNER_APPLICATION_APPROVED']);
    expect((await VendorSignupModel.findById(signup.id).lean())!.employeeId).toEqual(made._id);
  });

  it('lets a customer apply and keeps their bookings when approved', async () => {
    const customer = await UserModel.create({ name: 'Ravi', mobile: '9811122244', passwordHash: 'x', role: 'CUSTOMER', status: 'ACTIVE' });
    const record = await CustomerModel.create({ userId: customer._id, name: 'Ravi', mobile: '9811122244', type: 'INDIVIDUAL', customerCode: 'C-1' });
    await apply(vendor).expect(201);
    const signup = (await VendorSignupModel.findOne())!;
    const detail = await request(app).get(`/api/v1/vendor-app/signups/${signup.id}`).set(admin.header).expect(200);
    expect(detail.body.data.existingLogin).toEqual({ name: 'Ravi', role: 'CUSTOMER', blocksApproval: false });
    await review(signup.id, 'approve').expect(200);
    expect(await UserModel.countDocuments({ mobile: '9811122244' })).toBe(1);
    expect((await UserModel.findById(customer._id).lean())!.role).toBe('VENDOR_OWNER');
    expect(String((await CustomerModel.findById(record._id).lean())!.userId)).toBe(customer.id);
  });

  it('leaves nothing behind when an approval fails, and can be approved again', async () => {
    await apply({ ...vendor, documents: [{ kind: 'PAN', uploadId: await upload() }] }).expect(201);
    const signup = (await VendorSignupModel.findOne())!;
    // Meanwhile the office gave this number to someone else.
    const other = await signedIn('SALES_EXECUTIVE', { mobile: '9811122244' });
    expect(codeOf(await review(signup.id, 'approve').expect(409))).toBe('MOBILE_IN_USE');
    expect(await VendorModel.countDocuments()).toBe(0);
    expect(await VendorSignupModel.findById(signup.id).lean()).toMatchObject({ status: 'PENDING' });
    expect(await FileModel.countDocuments({ entityType: 'PARTNER_APPLICATION', entityId: signup._id })).toBe(1);
    expect(events()).toEqual(['PARTNER_APPLICATION_SUBMITTED']);

    await UserModel.deleteOne({ _id: other.id });
    await review(signup.id, 'approve').expect(200);
    expect(await VendorModel.countDocuments()).toBe(1);
  });

  it('asks for more papers and takes the answer from the applicant', async () => {
    const { body: { data: { applicationNo } } } = await apply(vendor).expect(201);
    const signup = (await VendorSignupModel.findOne())!;
    const status = (mobile: string, no = applicationNo) => request(app).get(`/api/v1/public/vendor-signups/${no}?mobile=${encodeURIComponent(mobile)}`);
    expect((await status('9811122244').expect(200)).body.data).toEqual({ status: 'PENDING' });
    await status('9811122245').expect(404);
    await status('9811122244', 'PA-22222222').expect(404);

    const answer = (uploadId: string) => request(app).post(`/api/v1/public/vendor-signups/${applicationNo}/documents`).send({ mobile: '9811122244', documents: [{ kind: 'CERTIFICATE', name: 'AC diploma', uploadId }] });
    expect(codeOf(await answer(await upload()).expect(409))).toBe('NO_DOCUMENTS_ASKED');

    await review(signup.id, 'request-documents', { note: 'The photo was not clear', documents: ['AC diploma'] }).expect(200);
    expect((await status('+91 98111 22244').expect(200)).body.data).toEqual({ status: 'PENDING', note: 'The photo was not clear', documentsNeeded: ['AC diploma'] });
    await review(signup.id, 'request-documents', { documents: ['PAN card'] }).expect(200);
    const asked = (notifyPartner as jest.Mock).mock.calls.map((c) => c[0]).filter((c) => c.event === 'PARTNER_DOCUMENTS_REQUIRED');
    expect(asked.map((c) => [c.attempt, c.note])).toEqual([[1, 'AC diploma. The photo was not clear'], [2, 'PAN card']]);

    await answer(await upload()).expect(200);
    expect((await status('9811122244').expect(200)).body.data).toEqual({ status: 'PENDING' });
    const list = await request(app).get('/api/v1/vendor-app/signups').set(admin.header).expect(200);
    expect(list.body.data[0]).toMatchObject({ documentsCount: 1, documentsState: 'RECEIVED' });
    expect((await VendorSignupModel.findById(signup.id).lean())!.partnerProfile!.certificates[0].fileId).toBeTruthy();

    await review(signup.id, 'reject', { note: 'Outside our area' }).expect(200);
    expect((await status('9811122244').expect(200)).body.data).toEqual({ status: 'REJECTED', note: 'Outside our area' });
    expect((notifyPartner as jest.Mock).mock.calls.at(-1)![0]).toMatchObject({ event: 'PARTNER_APPLICATION_REJECTED', note: 'Outside our area' });
    // After a rejection they may apply again.
    await apply(vendor).expect(201);
  });

  it('takes only real photos and PDFs, and only from the person who uploaded them', async () => {
    expect(codeOf(await request(app).post('/api/v1/public/vendor-signups/documents').attach('file', Buffer.from('<html>'), 'photo.jpg').expect(422))).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(codeOf(await request(app).post('/api/v1/public/vendor-signups/documents').attach('file', Buffer.alloc(11 * 1024 * 1024, 1), 'big.jpg').expect(422))).toBe('FILE_TOO_LARGE');
    const ticket = await upload();
    const forged = `${ticket.split('.')[0]}.${'0'.repeat(32)}`;
    expect(codeOf(await apply({ ...vendor, documents: [{ kind: 'PAN', uploadId: forged }] }).expect(422))).toBe('UPLOAD_NOT_FOUND');
    expect(await VendorSignupModel.countDocuments()).toBe(0);
    await apply({ ...vendor, documents: [{ kind: 'PAN', uploadId: ticket }] }).expect(201);
    // A ticket works once.
    expect(codeOf(await apply({ ...vendor, mobile: '9811122255', documents: [{ kind: 'PAN', uploadId: ticket }] }).expect(422))).toBe('UPLOAD_NOT_FOUND');

    const left = await upload();
    await FileModel.collection.updateOne({ _id: new Types.ObjectId(left.split('.')[0]) }, { $set: { createdAt: new Date(Date.now() - 2 * 86400000) } });
    await clearOldApplicantFiles();
    expect(await FileModel.exists({ _id: left.split('.')[0] })).toBeNull();
    expect(await FileModel.countDocuments({ entityType: 'PARTNER_APPLICATION' })).toBe(1);
  });

  it('shows papers only to the reviewers, and logs who looked', async () => {
    await apply({ ...vendor, documents: [{ kind: 'PAN', uploadId: await upload() }] }).expect(201);
    const signup = (await VendorSignupModel.findOne().lean())!;
    const content = `/api/v1/files/${signup.documents![0].fileId}/content`;
    await request(app).get(content).expect(401);
    await request(app).get(`/api/v1/files/${signup.documents![0].fileId}`).expect(404);
    expect((await request(app).get(`/api/v1/files?entityType=PARTNER_APPLICATION&entityId=${signup._id}`).expect(200)).body.data).toEqual([]);
    for (const [role, more] of [['BRANCH_MANAGER', { branchId: place.branch._id }], ['FINANCE_EXECUTIVE', {}], ['TECHNICIAN', {}], ['CUSTOMER', {}], ['VENDOR_OWNER', { vendorId: newId() }]] as const) {
      const other = await signedIn(role, more);
      await request(app).get(content).set(other.header).expect(404);
      await request(app).get(`/api/v1/vendor-app/signups/${signup._id}`).set(other.header).expect((res) => expect([403, 404]).toContain(res.status));
    }
    const seen = await request(app).get(content).set(admin.header).expect(200);
    expect(seen.headers).toMatchObject({ 'content-type': 'image/jpeg', 'cache-control': 'private, no-store' });
    expect(await ActivityLogModel.countDocuments({ action: 'PRIVATE_DOCUMENT_VIEWED' })).toBe(1);
  });
});
