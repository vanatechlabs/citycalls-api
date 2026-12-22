import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../../src/app';
import { UserModel } from '../../src/modules/users/users.model';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { MasterModel } from '../../src/modules/config/master.model';
import { ServiceModel } from '../../src/modules/catalog/catalog.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { BranchModel } from '../../src/modules/organization/organization.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { EstimateModel } from '../../src/modules/finance/estimates.model';
import { ProformaInvoiceModel } from '../../src/modules/finance/proformaInvoices.model';
import { InvoiceModel } from '../../src/modules/finance/invoices.model';
import { FieldLocationModel } from '../../src/modules/vendor-app/vendorApp.model';
import { convertEstimateToProforma } from '../../src/modules/finance/proformaInvoices.service';
import { quoteService } from '../../src/modules/catalog/servicePricing';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import { trigger } from '../../src/lib/notifications';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/realtime', () => ({ emitServiceRequestStatusChanged: jest.fn(), emitServiceRequestAssigned: jest.fn(), emitGateAccessChanged: jest.fn(), emitTechnicianLocationUpdated: jest.fn(), emitNotificationNew: jest.fn() }));
jest.mock('../../src/lib/pdfGenerator', () => ({ generateDocumentPdf: jest.fn(async () => '/doc.pdf') }));
jest.mock('../../src/lib/permissionCache', () => ({ getDataScope: (role: string) => (role === 'SUPER_ADMIN' ? 'ALL' : 'OWN') }));
jest.mock('../../src/lib/statusEngine', () => ({ assertValidTransition: jest.fn(), getAllowedTransitions: () => [] }));
jest.mock('../../src/lib/numbering', () => { let n = 0; return { getNextNumber: async () => `TEST-${++n}`, currentFinancialYear: () => '2026-27' }; });

const triggerMock = trigger as jest.MockedFunction<typeof trigger>;

describe('Field app money flow, job scoping, quitting and location (over HTTP)', () => {
  jest.setTimeout(120000);
  const app = createApp();
  let db: MongoMemoryReplSet;
  const bearer = (a: AccessTokenPayload) => 'Bearer ' + signAccessToken(a);
  const admin: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'SUPER_ADMIN' };
  const customerActor: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'CUSTOMER' };
  let tech: AccessTokenPayload;
  let otherTech: AccessTokenPayload;
  let customer: InstanceType<typeof CustomerModel>;
  let branch: InstanceType<typeof BranchModel>;
  let repair: InstanceType<typeof ServiceModel>;
  const address = { line1: 'Test address', city: 'Delhi', state: 'Delhi', pinCode: '110001', country: 'India' };

  beforeAll(async () => {
    db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(db.getUri());
    await Promise.all([InvoiceModel.init(), ServiceRequestModel.init(), ProformaInvoiceModel.init(), FieldLocationModel.init()]);
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });

  beforeEach(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
    triggerMock.mockClear();
    const techUserId = new Types.ObjectId().toString();
    const otherUserId = new Types.ObjectId().toString();
    await UserModel.create([
      { _id: admin.sub, name: 'Admin', mobile: '9000000100', passwordHash: 'x', role: 'SUPER_ADMIN', status: 'ACTIVE' },
      { _id: customerActor.sub, name: 'Customer', mobile: '9000000001', passwordHash: 'x', role: 'CUSTOMER', status: 'ACTIVE' },
      { _id: techUserId, name: 'Tech', mobile: '9000000002', passwordHash: 'x', role: 'TECHNICIAN', status: 'ACTIVE' },
      { _id: otherUserId, name: 'Other tech', mobile: '9000000003', passwordHash: 'x', role: 'TECHNICIAN', status: 'ACTIVE' },
    ]);
    customer = await CustomerModel.create({ name: 'Customer', userId: customerActor.sub, contacts: [{ mobile: '9000000001', isPrimary: true }] });
    const category = await MasterModel.create({ masterType: 'SERVICE_CATEGORY', key: 'HOME_APPLIANCES', label: 'Home Appliances' });
    branch = await BranchModel.create({ name: 'Branch', code: 'TEST', active: true, dailyCapacityPerSlot: 1, coverage: { pinCodes: ['110001'] }, serviceCategoryIds: [category._id], registeredAddress: { state: 'Delhi' } });
    repair = await ServiceModel.create({ name: 'Washing machine repair', categoryId: category._id, active: true, pricing: { basePrice: 999 } });
    const [emp, otherEmp] = await EmployeeModel.create([
      { userId: techUserId, branchId: branch._id, employeeCode: 'E1' },
      { userId: otherUserId, branchId: branch._id, employeeCode: 'E2' },
    ] as never[]);
    tech = { sub: techUserId, role: 'TECHNICIAN', employeeId: emp._id.toString() };
    otherTech = { sub: otherUserId, role: 'TECHNICIAN', employeeId: otherEmp._id.toString() };
  });

  async function job(status = 'PAYMENT_PENDING', assigneeId = tech.employeeId) {
    return ServiceRequestModel.create({
      number: `CC${Math.floor(Math.random() * 1e8)}`, customerId: customer._id, branchId: branch._id, serviceId: repair._id,
      addressSnapshot: address, source: 'CUSTOMER_APP', createdBy: admin.sub, status, bookingPrice: await quoteService(repair),
      assigneeType: 'EMPLOYEE', assigneeId,
    });
  }
  const estimate = (serviceRequestId: Types.ObjectId, number: string, status: string, total: number) => EstimateModel.create({
    number, customerId: customer._id, branchId: branch._id, serviceRequestId, financialYear: '2026-27',
    items: [{ description: 'Repair', qty: 1, unitPrice: total, lineTotal: total }], subtotal: total, total, status,
  });

  it('a job shows only its own estimates and bills, not those of the technician\'s other jobs', async () => {
    const jobA = await job();
    const jobB = await job('ESTIMATE_SHARED');
    await estimate(jobA._id, 'EST-A', 'APPROVED', 1301);
    await estimate(jobB._id, 'EST-B1', 'SHARED', 302);
    await estimate(jobB._id, 'EST-B2', 'SHARED', 302);

    const list = await request(app).get('/api/v1/estimates').query({ serviceRequestId: jobA.id }).set('Authorization', bearer(tech)).expect(200);
    expect(list.body.data.map((e: { number: string }) => e.number)).toEqual(['EST-A']);
    // Without a job it is still only the technician's own jobs.
    const mine = await request(app).get('/api/v1/estimates').set('Authorization', bearer(tech)).expect(200);
    expect(mine.body.data).toHaveLength(3);
    const theirs = await request(app).get('/api/v1/estimates').set('Authorization', bearer(otherTech)).expect(200);
    expect(theirs.body.data).toHaveLength(0);
  });

  it('the technician can create the final invoice from an accepted bill (used to fail with "Authentication required")', async () => {
    const sr = await job();
    const est = await estimate(sr._id, 'EST-1', 'APPROVED', 1301);
    const bill = await convertEstimateToProforma(est.id, admin);
    await ProformaInvoiceModel.updateOne({ _id: bill._id }, { status: 'ACCEPTED' });

    await request(app).get(`/api/v1/proforma-invoices/${bill.id}`).set('Authorization', bearer(tech)).expect(200);
    const res = await request(app).post(`/api/v1/proforma-invoices/${bill.id}/convert`).set('Authorization', bearer(tech)).expect(201);
    expect(res.body.data).toMatchObject({ status: 'ISSUED', total: 1301 });
    // Another technician's job stays hidden.
    await request(app).post(`/api/v1/proforma-invoices/${bill.id}/convert`).set('Authorization', bearer(otherTech)).expect(404);
  });

  it('accepting the bill in the customer app issues the invoice straight away, so both sides can take payment', async () => {
    const sr = await job();
    const est = await estimate(sr._id, 'EST-2', 'APPROVED', 1301);
    const bill = await convertEstimateToProforma(est.id, admin);
    await ProformaInvoiceModel.updateOne({ _id: bill._id }, { status: 'SHARED' });

    await request(app).patch(`/api/v1/proforma-invoices/${bill.id}/accept`).set('Authorization', bearer(customerActor)).expect(200);
    const invoice = await InvoiceModel.findOne({ proformaInvoiceId: bill._id }).lean();
    expect(invoice).toMatchObject({ status: 'ISSUED', total: 1301, amountPaid: 0 });
    expect((await ProformaInvoiceModel.findById(bill._id).lean())?.status).toBe('CONVERTED');

    const forTech = await request(app).get('/api/v1/invoices').query({ serviceRequestId: sr.id }).set('Authorization', bearer(tech)).expect(200);
    expect(forTech.body.data.map((i: { _id: string }) => i._id)).toEqual([invoice!._id.toString()]);
  });

  it('Quit job: only the assignee can ask, the office is told once, and closing the job clears it', async () => {
    const sr = await job('WORK_IN_PROGRESS');
    await request(app).post(`/api/v1/service-requests/${sr.id}/quit`).set('Authorization', bearer(otherTech)).send({ reason: 'Not mine' }).expect(404);
    await request(app).post(`/api/v1/service-requests/${sr.id}/quit`).set('Authorization', bearer(tech)).send({ reason: 'x' }).expect(422);

    const first = await request(app).post(`/api/v1/service-requests/${sr.id}/quit`).set('Authorization', bearer(tech)).send({ reason: 'Old / test job' }).expect(200);
    expect(first.body.data.alreadyAsked).toBe(false);
    expect((await ServiceRequestModel.findById(sr._id).lean())?.quitRequest?.reason).toBe('Old / test job');
    const officeAlerts = triggerMock.mock.calls.filter(([key]) => key === 'JOB_QUIT_REQUESTED');
    expect(officeAlerts.map(([, ctx]) => ctx.recipient.userId)).toEqual([admin.sub]);

    const again = await request(app).post(`/api/v1/service-requests/${sr.id}/quit`).set('Authorization', bearer(tech)).send({ reason: 'Customer cancelled' }).expect(200);
    expect(again.body.data.alreadyAsked).toBe(true);
    expect(triggerMock.mock.calls.filter(([key]) => key === 'JOB_QUIT_REQUESTED')).toHaveLength(1);

    // The office closes it without messaging the customer.
    triggerMock.mockClear();
    await request(app).post(`/api/v1/service-requests/${sr.id}/cancel`).set('Authorization', bearer(admin)).send({ reason: 'Old / test job', notifyCustomer: false }).expect(200);
    const closed = await ServiceRequestModel.findById(sr._id).lean();
    expect(closed?.status).toBe('CANCELLED');
    expect(closed?.quitRequest?.reason).toBeUndefined();
    expect(triggerMock.mock.calls.some(([key]) => key === 'SERVICE_REQUEST_CANCELLED')).toBe(false);

    const fresh = await job('ASSIGNED_TO_EMPLOYEE');
    const notYet = await request(app).post(`/api/v1/service-requests/${fresh.id}/quit`).set('Authorization', bearer(tech)).send({ reason: 'Busy' }).expect(409);
    expect(notYet.body.errors?.[0]?.code ?? notYet.body.code).toBeDefined();
  });

  it('saves the time the phone took the fix and ignores a late, older fix', async () => {
    const twoMinAgo = new Date(Date.now() - 2 * 60_000);
    await request(app).post('/api/v1/me/location').set('Authorization', bearer(tech))
      .send({ lat: 28.67, lng: 77.36, recordedAt: twoMinAgo.toISOString(), accuracy: 12 }).expect(200);
    let saved = await FieldLocationModel.findOne({ userId: tech.sub }).lean();
    expect(Math.abs(saved!.at.getTime() - twoMinAgo.getTime())).toBeLessThan(1000);

    await request(app).post('/api/v1/me/location').set('Authorization', bearer(tech))
      .send({ lat: 10, lng: 10, recordedAt: new Date(Date.now() - 30 * 60_000).toISOString() }).expect(200);
    saved = await FieldLocationModel.findOne({ userId: tech.sub }).lean();
    expect(saved!.geo).toEqual({ lat: 28.67, lng: 77.36 });

    // Old apps send no time: it counts as now.
    await request(app).post('/api/v1/me/location').set('Authorization', bearer(tech)).send({ lat: 28.7, lng: 77.4 }).expect(200);
    saved = await FieldLocationModel.findOne({ userId: tech.sub }).lean();
    expect(saved!.geo).toEqual({ lat: 28.7, lng: 77.4 });
    expect(Date.now() - saved!.at.getTime()).toBeLessThan(5000);
    expect(await FieldLocationModel.countDocuments()).toBe(1);
  });
});
