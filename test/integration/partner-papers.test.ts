import request from 'supertest';
import { createApp } from '../../src/app';
import { indiaDay } from '../../src/lib/indiaDate';
import { openSecret } from '../../src/lib/secretBox';
import { ActivityLogModel } from '../../src/modules/audit/activityLog.model';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { FileModel } from '../../src/modules/files/files.model';
import { VendorSignupModel } from '../../src/modules/vendor-app/vendorApp.model';
import { VendorModel, VendorTechnicianModel } from '../../src/modules/vendors/vendors.model';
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

type Person = Awaited<ReturnType<typeof signedIn>>;
interface Paper { kind: string; item: string | null; front: string | null; back: string | null; status: string; note: string | null; validity: string | null; number: string; name: string | null }

describe('Papers of partners: driving licence and a picture of every document', () => {
  jest.setTimeout(180000);
  const app = createApp();
  const api = '/api/v1';
  // Made-up numbers.
  const NUMBER = 'MH1220110012345';
  const MASKED = 'MH12xxxxxxxxx45';
  const inDays = (n: number) => indiaDay(new Date(Date.now() + n * 86_400_000));
  const licence = { number: 'mh12 2011-0012345', expiresAt: '2040-05-31' };
  let admin: Person; let owner: Person; let manager: Person; let technician: Person; let stranger: Person; let customer: Person;
  let mine: string; let theirs: string; let myTech: string;
  let place: Awaited<ReturnType<typeof setUpBranch>>;

  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string, as?: Person, body?: object) => {
    const req = request(app)[method](api + path);
    return (as ? req.set(as.header) : req).send(body);
  };
  const codeOf = (res: request.Response) => res.body.errors?.[0]?.code;
  const fieldOf = (res: request.Response) => res.body.errors?.[0]?.field;
  const ticket = async (buffer = JPEG, name = 'p.jpg') => (await request(app).post(`${api}/public/vendor-signups/documents`).attach('file', buffer, name).expect(201)).body.data.uploadId as string;
  const idOfTicket = (t: string) => t.split('.')[0];
  const upload = async (as: Person, entityType = 'PARTNER_DRAFT', entityId = newId(), pdf = false) => (await request(app).post(`${api}/files/upload`).set(as.header)
    .field({ category: 'VENDOR_DOCUMENT', entityType, entityId }).attach('file', pdf ? PDF : JPEG, pdf ? { filename: 'p.pdf', contentType: 'application/pdf' } : { filename: 'p.jpg', contentType: 'image/jpeg' }).expect(201)).body.data._id as string;
  const open = (id: string | null, as?: Person) => call('get', `/files/${id}/content`, as);
  const paper = (papers: Paper[], kind: string) => papers.find((p) => p.kind === kind)!;

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    await setUpRights();
    await setUpSkills();
    place = await setUpBranch();
    admin = await signedIn('ADMIN');
    customer = await signedIn('CUSTOMER');
    mine = (await VendorModel.create({ companyName: 'Cool Fix', pan: 'ABCDE1234F' })).id;
    theirs = (await VendorModel.create({ companyName: 'Other Company' })).id;
    owner = await signedIn('VENDOR_OWNER', { vendorId: mine });
    manager = await signedIn('VENDOR_MANAGER', { vendorId: mine });
    technician = await signedIn('VENDOR_TECHNICIAN', { vendorId: mine });
    stranger = await signedIn('VENDOR_TECHNICIAN', { vendorId: theirs });
    myTech = (await VendorTechnicianModel.create({ userId: technician.id, vendorId: mine })).id;
    await VendorTechnicianModel.create({ userId: stranger.id, vendorId: theirs });
  });
  afterEach(removeUploads);

  const applicant = { contactName: 'Ravi Kumar', mobile: '9811122244', email: 'ravi@example.com', city: 'Noida', pinCodes: ['201301'], skills: ['AC servicing'], pan: 'ABCDE1234F', aadhaarLast4: '4321' };
  const apply = (body: object) => call('post', '/public/vendor-signups', undefined, { ...applicant, partnerType: 'VENDOR', companyName: 'Ravi Services', ...body });

  it.each(['VENDOR', 'EMPLOYEE'])('takes every paper of an application (%s) along through approval, both sides', async (partnerType) => {
    const kinds = ['PHOTO', 'AADHAAR', 'AADHAAR', 'PAN', 'DRIVING_LICENCE', 'DRIVING_LICENCE', 'GST', 'BANK'];
    const documents = [];
    for (const kind of kinds) documents.push({ kind, uploadId: await ticket(kind === 'BANK' ? PDF : JPEG, kind === 'BANK' ? 'p.pdf' : 'p.jpg') });
    const ids = documents.map((d) => idOfTicket(d.uploadId));
    await apply({ partnerType, drivingLicence: licence, documents }).expect(201);

    const signup = (await VendorSignupModel.findOne().lean())!;
    const list = await call('get', '/vendor-app/signups', admin).expect(200);
    expect(list.body.data[0].drivingLicence).toMatchObject({ numberMasked: MASKED, expiresAt: '2040-05-31', status: 'VALID' });
    const detail = await call('get', `/vendor-app/signups/${signup._id}`, admin).expect(200);
    expect(paper(detail.body.data.papers, 'DRIVING_LICENCE')).toMatchObject({ front: ids[4], back: ids[5], number: MASKED, validity: 'VALID', status: 'PENDING' });
    expect(paper(detail.body.data.papers, 'AADHAAR')).toMatchObject({ front: ids[1], back: ids[2], number: '4321' });
    expect(paper(detail.body.data.papers, 'PHOTO').front).toBe(ids[0]);

    const approved = await call('patch', `/vendor-app/signups/${signup._id}/approve`, admin, { branchId: place.branch.id }).expect(200);
    const { vendorId, employeeId } = approved.body.data;
    const view = await call('get', vendorId ? `/vendors/${vendorId}` : `/employees/${employeeId}`, admin).expect(200);
    expect(view.body.data.identity).toMatchObject({
      panMasked: 'ABCxxxxx4F', aadhaarLast4: '4321', panFileId: ids[3], aadhaarFileId: ids[1], aadhaarBackFileId: ids[2],
      drivingLicence: { numberMasked: MASKED, expiresAt: '2040-05-31', fileId: ids[4], backFileId: ids[5], status: 'VALID' },
    });
    if (vendorId) expect(view.body.data.identity).toMatchObject({ photoFileId: ids[0], gstFileId: ids[6], bankFileId: ids[7] });
    for (const id of ids) await open(id, admin).expect(200);

    // Sealed in the database, never in full in an answer or a log.
    const raw = await (vendorId ? VendorModel : EmployeeModel).collection.findOne({ 'identity.drivingLicence': { $exists: true } });
    expect(openSecret(raw!.identity.drivingLicence.numberSealed)).toBe(NUMBER);
    expect(JSON.stringify(raw)).not.toContain(NUMBER);
    for (const body of [list.body, detail.body, approved.body, view.body, await ActivityLogModel.find().lean()]) {
      expect(JSON.stringify(body)).not.toMatch(/MH1220110012345|numberSealed|panSealed|ABCDE1234F/);
    }
    if (employeeId) expect((await call('get', '/employees', admin).expect(200)).body.data[0]).toMatchObject({ drivingLicence: { status: 'VALID', expiresAt: '2040-05-31' } });
    expect(JSON.stringify((await call('get', employeeId ? '/employees' : '/vendors', admin)).body)).not.toMatch(/panFileId|aadhaarFileId/);
  });

  it('accepts an application without a licence and refuses half a licence or one that ran out', async () => {
    const documents = [{ kind: 'DRIVING_LICENCE', uploadId: await ticket() }];
    expect(fieldOf(await apply({ drivingLicence: licence }).expect(422))).toMatch(/drivingLicence/);
    expect(codeOf(await apply({ documents }).expect(422))).toBe('LICENCE_INCOMPLETE');
    expect(codeOf(await apply({ documents, drivingLicence: { number: NUMBER } }).expect(422))).toBe('LICENCE_INCOMPLETE');
    const expired = await apply({ documents, drivingLicence: { ...licence, expiresAt: inDays(-1) } }).expect(422);
    expect(codeOf(expired)).toBe('LICENCE_EXPIRED');
    for (const wrong of [{ number: '12345' }, { number: 'MH12XYZ' }, { expiresAt: '2040-02-31' }, { expiresAt: '31/05/2040' }]) await apply({ documents, drivingLicence: { ...licence, ...wrong } }).expect(422);
    expect(await VendorSignupModel.countDocuments()).toBe(0);
    // The same upload still works after the mistakes, and today is still valid.
    await apply({ documents, drivingLicence: { ...licence, expiresAt: inDays(0) } }).expect(201);
    await apply({ mobile: '9811122255' }).expect(201);
    expect((await VendorSignupModel.findOne({ mobile: '9811122255' }).select('+identity').lean())!.identity!.drivingLicence).toBeUndefined();
  });

  it('lets the office ask for the licence, and takes it afterwards from the applicant or at the desk', async () => {
    const first = [await ticket(), await ticket()];
    const { applicationNo } = (await apply({ documents: first.map((uploadId) => ({ kind: 'AADHAAR', uploadId })) }).expect(201)).body.data;
    const id = (await VendorSignupModel.findOne())!.id;
    await call('patch', `/vendor-app/signups/${id}/request-documents`, admin, { note: '', documents: ['Driving licence'] }).expect(200);
    const answer = (body: object) => call('post', `/public/vendor-signups/${applicationNo}/documents`, undefined, { mobile: applicant.mobile, ...body });
    const [front, aadhaar] = [await ticket(), await ticket()];
    const documents = [{ kind: 'DRIVING_LICENCE', uploadId: front }, { kind: 'AADHAAR', uploadId: aadhaar }];
    expect(codeOf(await answer({ documents }).expect(422))).toBe('LICENCE_INCOMPLETE');
    await answer({ documents, drivingLicence: licence }).expect(200);

    let detail = (await call('get', `/vendor-app/signups/${id}`, admin).expect(200)).body.data;
    expect(detail.documentsState).toBe('RECEIVED');
    expect(paper(detail.papers, 'DRIVING_LICENCE')).toMatchObject({ front: idOfTicket(front), back: null, number: MASKED });
    // The new card has one picture, so the back of the old one is history now.
    expect(paper(detail.papers, 'AADHAAR')).toMatchObject({ front: idOfTicket(aadhaar), back: null });
    expect(detail.replacedPapers.map((r: { fileId: string }) => r.fileId).sort()).toEqual(first.map(idOfTicket).sort());

    const added = await upload(admin);
    await call('post', `/vendor-app/signups/${id}/documents`, owner, { documents: [{ kind: 'GST', fileId: added }] }).expect(403);
    detail = (await call('post', `/vendor-app/signups/${id}/documents`, admin, { documents: [{ kind: 'GST', fileId: added }, { kind: 'DRIVING_LICENCE', side: 'BACK', fileId: await upload(admin) }] }).expect(200)).body.data;
    expect(paper(detail.papers, 'GST').front).toBe(added);
    expect(paper(detail.papers, 'DRIVING_LICENCE')).toMatchObject({ front: idOfTicket(front), back: expect.any(String) });
    await open(added, owner).expect(404);
  });

  it('opens each paper of a vendor for the office and the owner only, and logs every look', async () => {
    const identity: Record<string, unknown> = { aadhaarLast4: '4321' };
    for (const key of ['photoFileId', 'aadhaarFileId', 'aadhaarBackFileId', 'panFileId', 'gstFileId', 'bankFileId']) identity[key] = await upload(owner, 'VENDOR_KYC', mine, key === 'gstFileId');
    identity.drivingLicence = { ...licence, fileId: await upload(owner), backFileId: await upload(owner) };
    const saved = await call('patch', `/vendors/${mine}`, owner, { identity }).expect(200);
    const { papers } = saved.body.data as { papers: Paper[] };
    const ids = papers.flatMap((p) => [p.front, p.back]).filter((id): id is string => !!id);
    expect(ids).toHaveLength(8);
    expect(papers.every((p) => p.status === 'PENDING' || (p.kind === 'PHOTO' && p.status === 'ADDED') || p.kind === 'BANK')).toBe(true);

    const other = await signedIn('VENDOR_OWNER', { vendorId: theirs });
    const branchManager = await signedIn('BRANCH_MANAGER', { branchId: place.branch.id });
    for (const id of ids) {
      expect((await open(id, admin).expect(200)).headers['cache-control']).toContain('no-store');
      await open(id, owner).expect(200);
      for (const person of [other, stranger, technician, customer, branchManager]) await open(id, person).expect(404);
      await open(id).expect(401);
      await call('get', `/files/${id}`).expect(404);
      await call('delete', `/files/${id}`, owner).expect(403);
    }
    expect(await ActivityLogModel.countDocuments({ action: 'PRIVATE_DOCUMENT_VIEWED' })).toBe(ids.length * 2);
    // The manager runs the team, not the owner's papers.
    expect((await call('get', `/vendors/${mine}`, manager).expect(200)).body.data).not.toHaveProperty('identity');
    await call('patch', `/vendors/${mine}`, manager, { identity: { aadhaarLast4: '1111' } }).expect(403);
    await call('patch', `/vendors/${mine}/technicians/${myTech}`, manager, { identity: { panFileId: identity.aadhaarFileId } }).expect(422);
  });

  it('shows the licence in KYC review without making a vendor incomplete', async () => {
    const queue = async () => (await call('get', '/vendor-app/kyc?status=ALL', admin).expect(200)).body.data.items.find((v: { _id: string }) => v._id === mine);
    expect((await queue()).items.map((i: { item: string }) => i.item)).toEqual(['gst', 'pan', 'bank', 'agreement']);
    const review = (body: object, as = admin) => call('patch', `/vendors/${mine}/kyc`, as, body);
    expect(codeOf(await review({ item: 'drivingLicence', status: 'VERIFIED' }).expect(409))).toBe('KYC_VALUE_MISSING');

    await call('patch', `/vendors/${mine}`, admin, { identity: { drivingLicence: { ...licence, expiresAt: inDays(10), fileId: await upload(admin) } } }).expect(200);
    expect(await queue()).toMatchObject({ drivingLicence: { numberMasked: MASKED, status: 'EXPIRING' }, items: expect.arrayContaining([expect.objectContaining({ item: 'drivingLicence', status: 'PENDING' })]) });
    await review({ item: 'drivingLicence', status: 'VERIFIED' }).expect(200);
    const kyc = async () => paper((await call('get', `/vendors/${mine}/kyc`, admin).expect(200)).body.data.papers, 'DRIVING_LICENCE');
    expect(await kyc()).toMatchObject({ status: 'VERIFIED', validity: 'EXPIRING' });
    const before = (await kyc()).front;

    // The masked form sent back unchanged keeps the check; a new picture asks for another look and keeps the old one.
    await call('patch', `/vendors/${mine}`, owner, { identity: { drivingLicence: { number: MASKED, expiresAt: inDays(10) } } }).expect(200);
    expect((await kyc()).status).toBe('VERIFIED');
    await call('patch', `/vendors/${mine}`, owner, { identity: { drivingLicence: { fileId: await upload(owner) } } }).expect(200);
    expect(await kyc()).toMatchObject({ status: 'PENDING', note: 'Changed after review', number: MASKED });
    const detail = (await call('get', `/vendors/${mine}/kyc`, admin).expect(200)).body.data;
    expect(detail.replacedPapers).toEqual([expect.objectContaining({ paper: 'drivingLicence', side: 'FRONT', fileId: before })]);
    await open(before, admin).expect(200);
    expect(openSecret((await VendorModel.collection.findOne({ companyName: 'Cool Fix' }))!.identity.drivingLicence.numberSealed)).toBe(NUMBER);
  });

  it('keeps an employee editable after the licence ran out, and marks it', async () => {
    const made = await call('post', '/employees', admin, { name: 'Asha', mobile: '9811133311', branchId: place.branch.id, identity: { drivingLicence: { ...licence, fileId: await upload(admin) } } }).expect(201);
    const id = made.body.data._id;
    await EmployeeModel.updateOne({ _id: id }, { $set: { 'identity.drivingLicence.expiresAt': inDays(-3) } });
    const same = { number: MASKED, expiresAt: inDays(-3) };
    const saved = await call('patch', `/employees/${id}`, admin, { city: 'Delhi', identity: { drivingLicence: same } }).expect(200);
    expect(saved.body.data).toMatchObject({ city: 'Delhi', identity: { drivingLicence: { status: 'EXPIRED' } }, vendorApp: { canSignIn: true } });
    expect(codeOf(await call('patch', `/employees/${id}`, admin, { identity: { drivingLicence: { ...same, expiresAt: inDays(-2) } } }).expect(422))).toBe('LICENCE_EXPIRED');
    await call('patch', `/employees/${id}/papers`, admin, { item: 'drivingLicence', status: 'REJECTED' }).expect(422);
    const reviewed = await call('patch', `/employees/${id}/papers`, admin, { item: 'drivingLicence', status: 'REJECTED', note: 'Expired, send the new one' }).expect(200);
    expect(paper(reviewed.body.data.papers, 'DRIVING_LICENCE')).toMatchObject({ status: 'REJECTED', note: 'Expired, send the new one', validity: 'EXPIRED' });
    expect(codeOf(await call('patch', `/employees/${id}/papers`, admin, { item: 'aadhaar', status: 'VERIFIED' }).expect(409))).toBe('KYC_VALUE_MISSING');
  });

  it('lets the owner add a technician with papers, and the technician see and add only their own', async () => {
    const drivingLicence = { ...licence, fileId: await upload(owner, 'VENDOR_KYC', mine), backFileId: await upload(owner) };
    const added = await call('post', `/vendors/${mine}/technicians/invite`, owner, { name: 'New Person', mobile: '9811100002', identity: { panNumber: 'ZZZZZ9999Z', drivingLicence } }).expect(201);
    expect(added.body.data).toMatchObject({ drivingLicence: { numberMasked: MASKED, status: 'VALID' }, identity: { panMasked: 'ZZZxxxxx9Z' } });
    expect(JSON.stringify(added.body)).not.toMatch(/ZZZZZ9999Z|MH1220110012345|Sealed/);
    await open(drivingLicence.fileId, manager).expect(200);
    await open(drivingLicence.fileId, technician).expect(404);

    const picture = await upload(technician);
    await call('patch', '/vendor-app/my-papers', technician, { identity: { panFileId: drivingLicence.fileId } }).expect(422);
    await call('patch', '/vendor-app/my-papers', technician, { identity: { bankFileId: picture } }).expect(403);
    const own = await call('patch', '/vendor-app/my-papers', technician, { identity: { aadhaarLast4: '9876', aadhaarFileId: picture }, certificates: [{ name: 'AC course', skillKey: 'AC_SERVICE', fileId: await upload(technician, undefined, undefined, true) }] }).expect(200);
    expect(own.body.data).toMatchObject({ partnerType: 'VENDOR_TECHNICIAN' });
    expect(paper(own.body.data.papers, 'AADHAAR')).toMatchObject({ front: picture, status: 'PENDING' });
    expect(paper(own.body.data.papers, 'CERTIFICATE')).toMatchObject({ name: 'AC course', status: 'PENDING' });
    await open(picture, technician).expect(200);
    await open(picture, stranger).expect(404);
    await open(picture, customer).expect(404);

    await call('patch', `/vendors/${mine}/technicians/${myTech}/papers`, owner, { item: 'aadhaar', status: 'VERIFIED' }).expect(403);
    await call('patch', `/vendors/${theirs}/technicians/${myTech}/papers`, admin, { item: 'aadhaar', status: 'VERIFIED' }).expect(404);
    await call('patch', `/vendors/${mine}/technicians/${myTech}/papers`, admin, { item: 'aadhaar', status: 'REJECTED', note: 'Not readable' }).expect(200);
    expect(paper((await call('get', '/vendor-app/my-papers', technician).expect(200)).body.data.papers, 'AADHAAR')).toMatchObject({ status: 'REJECTED', note: 'Not readable' });
    const kyc = (await call('get', `/vendors/${mine}/kyc`, admin).expect(200)).body.data;
    expect(kyc.team).toHaveLength(2);
  });

  it('gives the owner and an employee their own papers, and nobody else a page', async () => {
    expect((await call('get', '/vendor-app/my-papers', owner).expect(200)).body.data).toMatchObject({ partnerType: 'VENDOR', papers: expect.arrayContaining([expect.objectContaining({ kind: 'PAN', number: 'ABCxxxxx4F', front: null, status: 'PENDING' })]) });
    for (const person of [manager, customer, admin]) await call('get', '/vendor-app/my-papers', person).expect(403);
    await call('get', '/vendor-app/my-papers').expect(401);
    const worker = await signedIn('TECHNICIAN', { branchId: place.branch.id });
    await call('get', '/vendor-app/my-papers', worker).expect(404);
    const record = await EmployeeModel.create({ userId: worker.id, branchId: place.branch.id });
    const picture = await upload(worker);
    await call('patch', '/vendor-app/my-papers', worker, { identity: { drivingLicence: { ...licence, fileId: picture } } }).expect(200);
    await open(picture, worker).expect(200);
    await open(picture, admin).expect(200);
    await call('patch', `/employees/${record.id}/papers`, worker, { item: 'drivingLicence', status: 'VERIFIED' }).expect(403);
    expect((await FileModel.findById(picture).lean())!.entityType).toBe('EMPLOYEE_KYC');
  });
});
