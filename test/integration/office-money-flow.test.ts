import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../../src/app';
import { UserModel } from '../../src/modules/users/users.model';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { MasterModel } from '../../src/modules/config/master.model';
import { StatusTransitionModel } from '../../src/modules/config/statusTransition.model';
import { ServiceModel } from '../../src/modules/catalog/catalog.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { BranchModel } from '../../src/modules/organization/organization.model';
import { VendorModel } from '../../src/modules/vendors/vendors.model';
import { VendorInvoiceModel } from '../../src/modules/vendors/vendorFinance.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { EstimateModel } from '../../src/modules/finance/estimates.model';
import { InvoiceModel } from '../../src/modules/finance/invoices.model';
import { PaymentReceiptModel } from '../../src/modules/finance/paymentReceipts.model';
import { quoteService } from '../../src/modules/catalog/servicePricing';
import { loadStatusEngineCache } from '../../src/lib/statusEngine';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import { trigger } from '../../src/lib/notifications';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/realtime', () => ({ emitServiceRequestStatusChanged: jest.fn(), emitServiceRequestAssigned: jest.fn(), emitGateAccessChanged: jest.fn(), emitTechnicianLocationUpdated: jest.fn(), emitNotificationNew: jest.fn() }));
jest.mock('../../src/lib/pdfGenerator', () => ({ generateDocumentPdf: jest.fn(async () => '/doc.pdf') }));
jest.mock('../../src/lib/permissionCache', () => ({ getDataScope: (role: string) => (role === 'SUPER_ADMIN' ? 'ALL' : 'OWN') }));
jest.mock('../../src/lib/numbering', () => { let n = 0; return { getNextNumber: async () => `TEST-${++n}`, currentFinancialYear: () => '2026-27' }; });

const triggerMock = trigger as jest.MockedFunction<typeof trigger>;
const PAY_ROLES = ['EMPLOYEE', 'TECHNICIAN', 'VENDOR_TECHNICIAN', 'FINANCE_EXECUTIVE', 'ACCOUNTANT'];

describe('Office side of money and quit requests (over HTTP, real status engine)', () => {
  jest.setTimeout(120000);
  const app = createApp();
  let db: MongoMemoryReplSet;
  const bearer = (a: AccessTokenPayload) => 'Bearer ' + signAccessToken(a);
  const admin: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'SUPER_ADMIN' };
  let tech: AccessTokenPayload;
  let vendorTech: AccessTokenPayload;
  let vendorId: string;
  let customer: InstanceType<typeof CustomerModel>;
  let branch: InstanceType<typeof BranchModel>;
  let repair: InstanceType<typeof ServiceModel>;
  const address = { line1: 'Test address', city: 'Delhi', state: 'Delhi', pinCode: '110001', country: 'India' };

  beforeAll(async () => {
    db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(db.getUri());
    await Promise.all([InvoiceModel.init(), ServiceRequestModel.init(), PaymentReceiptModel.init(), VendorInvoiceModel.init()]);
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });

  beforeEach(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
    triggerMock.mockClear();
    // Only the payment move is in the "database" matrix; the office take-back
    // rows must come from the code's built-in defaults.
    await StatusTransitionModel.create([
      { entityType: 'SERVICE_REQUEST', fromStatus: 'PAYMENT_PENDING', toStatus: 'PAID', allowedRoles: PAY_ROLES },
    ]);
    await loadStatusEngineCache();

    const vendor = await VendorModel.create({ companyName: 'Cool Fix', commissionModel: 'FIXED', commissionRate: 10 });
    vendorId = vendor.id;
    const techUserId = new Types.ObjectId().toString();
    const vendorTechId = new Types.ObjectId().toString();
    await UserModel.create([
      { _id: admin.sub, name: 'Admin', mobile: '9000000100', passwordHash: 'x', role: 'SUPER_ADMIN', status: 'ACTIVE' },
      { _id: techUserId, name: 'Ravi Tech', mobile: '9000000002', passwordHash: 'x', role: 'TECHNICIAN', status: 'ACTIVE' },
      { _id: vendorTechId, name: 'Vendor Tech', mobile: '9000000003', passwordHash: 'x', role: 'VENDOR_TECHNICIAN', status: 'ACTIVE', vendorId: vendor._id },
    ]);
    customer = await CustomerModel.create({ name: 'Customer', contacts: [{ mobile: '9000000001', isPrimary: true }] });
    const category = await MasterModel.create({ masterType: 'SERVICE_CATEGORY', key: 'HOME_APPLIANCES', label: 'Home Appliances' });
    branch = await BranchModel.create({ name: 'Branch', code: 'TEST', active: true, dailyCapacityPerSlot: 1, coverage: { pinCodes: ['110001'] }, serviceCategoryIds: [category._id], registeredAddress: { state: 'Delhi' } });
    repair = await ServiceModel.create({ name: 'Washing machine repair', categoryId: category._id, active: true, pricing: { basePrice: 999 } });
    const [emp] = await EmployeeModel.create([{ userId: techUserId, branchId: branch._id, employeeCode: 'E1' }] as never[]);
    tech = { sub: techUserId, role: 'TECHNICIAN', employeeId: emp._id.toString() };
    vendorTech = { sub: vendorTechId, role: 'VENDOR_TECHNICIAN', vendorId };
  });

  async function job(status: string, assignee: { type: 'EMPLOYEE' | 'VENDOR'; id: string } = { type: 'EMPLOYEE', id: tech.employeeId! }) {
    return ServiceRequestModel.create({
      number: `CC${Math.floor(Math.random() * 1e8)}`, customerId: customer._id, branchId: branch._id, serviceId: repair._id,
      addressSnapshot: address, source: 'CUSTOMER_APP', createdBy: admin.sub, status, bookingPrice: await quoteService(repair),
      assigneeType: assignee.type, assigneeId: assignee.id,
      ...(assignee.type === 'VENDOR' ? { vendorTechnicianUserId: vendorTech.sub } : {}),
    });
  }
  const invoiceFor = (sr: { _id: Types.ObjectId }, total: number) => InvoiceModel.create({
    number: `INV-${Math.floor(Math.random() * 1e8)}`, customerId: customer._id, branchId: branch._id, serviceRequestId: sr._id,
    financialYear: '2026-27', items: [{ description: 'Repair', qty: 1, unitPrice: total, lineTotal: total }], subtotal: total, total, status: 'ISSUED',
  });
  const payCash = (invoiceId: string, amount: number, who: AccessTokenPayload) => request(app)
    .post(`/api/v1/invoices/${invoiceId}/payments`).set('Authorization', bearer(who))
    .send({ idempotencyKey: `cash-${invoiceId}-${amount}`, amount, method: 'CASH' });

  it('the office takes a job back or keeps it with the technician, and the technician is told', async () => {
    const sr = await job('ACCEPTED');
    await request(app).post(`/api/v1/service-requests/${sr.id}/quit/decision`).set('Authorization', bearer(admin)).send({ decision: 'RELEASE' }).expect(409);
    await request(app).post(`/api/v1/service-requests/${sr.id}/quit`).set('Authorization', bearer(tech)).send({ reason: 'Bike broke down' }).expect(200);

    const flagged = await request(app).get('/api/v1/service-requests').query({ quitRequested: 'true' }).set('Authorization', bearer(admin)).expect(200);
    expect(flagged.body.data.map((j: { _id: string }) => j._id)).toEqual([sr.id]);

    // The technician can't answer their own request.
    await request(app).post(`/api/v1/service-requests/${sr.id}/quit/decision`).set('Authorization', bearer(tech)).send({ decision: 'RELEASE' }).expect(403);

    triggerMock.mockClear();
    const res = await request(app).post(`/api/v1/service-requests/${sr.id}/quit/decision`).set('Authorization', bearer(admin)).send({ decision: 'RELEASE', note: 'Giving it to Amit' }).expect(200);
    expect(res.body.data.status).toBe('REASSIGNMENT_REQUIRED');
    const released = await ServiceRequestModel.findById(sr._id).lean();
    expect(released?.status).toBe('REASSIGNMENT_REQUIRED');
    expect(released?.quitRequest?.at).toBeUndefined();
    expect(triggerMock.mock.calls.filter(([key]) => key === 'JOB_QUIT_APPROVED').map(([, ctx]) => ctx.recipient.userId)).toEqual([tech.sub]);

    // KEEP: the request goes away, the job stays where it was.
    const other = await job('WORK_IN_PROGRESS');
    await request(app).post(`/api/v1/service-requests/${other.id}/quit`).set('Authorization', bearer(tech)).send({ reason: 'Too far' }).expect(200);
    triggerMock.mockClear();
    await request(app).post(`/api/v1/service-requests/${other.id}/quit/decision`).set('Authorization', bearer(admin)).send({ decision: 'KEEP' }).expect(200);
    const kept = await ServiceRequestModel.findById(other._id).lean();
    expect(kept?.status).toBe('WORK_IN_PROGRESS');
    expect(kept?.quitRequest?.at).toBeUndefined();
    expect(triggerMock.mock.calls.some(([key]) => key === 'JOB_QUIT_DECLINED')).toBe(true);

    // Work already done: it can't be handed back, only closed or paid.
    const billed = await job('PAYMENT_PENDING');
    await request(app).post(`/api/v1/service-requests/${billed.id}/quit`).set('Authorization', bearer(tech)).send({ reason: 'Old / test job' }).expect(200);
    const refused = await request(app).post(`/api/v1/service-requests/${billed.id}/quit/decision`).set('Authorization', bearer(admin)).send({ decision: 'RELEASE' }).expect(409);
    expect(JSON.stringify(refused.body)).toContain('WORK_FINISHED');
  });

  it('cash a technician collects waits under "Cash with staff" until the office marks it received', async () => {
    const sr = await job('PAYMENT_PENDING');
    const invoice = await invoiceFor(sr, 1301);
    await payCash(invoice.id, 1301, tech).expect(201);
    expect((await ServiceRequestModel.findById(sr._id).lean())?.status).toBe('CLOSED'); // paid = closed at once

    await request(app).get('/api/v1/cash-collections').set('Authorization', bearer(tech)).expect(403);
    const withStaff = await request(app).get('/api/v1/cash-collections').set('Authorization', bearer(admin)).expect(200);
    expect(withStaff.body.data.items).toHaveLength(1);
    expect(withStaff.body.data.items[0]).toMatchObject({ amount: 1301, jobNumber: sr.number, invoiceNumber: invoice.number, collector: { name: 'Ravi Tech' } });
    expect(withStaff.body.data.summary).toMatchObject({ withStaffAmount: 1301, withStaffCount: 1 });

    triggerMock.mockClear();
    const id = withStaff.body.data.items[0]._id;
    const received = await request(app).post('/api/v1/cash-collections/receive').set('Authorization', bearer(admin)).send({ ids: [id], note: 'Counted at desk' }).expect(200);
    expect(received.body.data).toEqual({ received: 1, amount: 1301 });
    expect(triggerMock.mock.calls.filter(([key]) => key === 'CASH_HANDOVER_RECEIVED').map(([, ctx]) => ctx.recipient.userId)).toEqual([tech.sub]);

    const after = await request(app).get('/api/v1/cash-collections').set('Authorization', bearer(admin)).expect(200);
    expect(after.body.data.items).toHaveLength(0);
    const done = await request(app).get('/api/v1/cash-collections').query({ state: 'RECEIVED' }).set('Authorization', bearer(admin)).expect(200);
    expect(done.body.data.items[0].handover.note).toBe('Counted at desk');
    await request(app).post('/api/v1/cash-collections/receive').set('Authorization', bearer(admin)).send({ ids: [id] }).expect(409);
  });

  it('a paid partner job gets its vendor invoice by itself, with the cash the vendor kept taken off', async () => {
    const sr = await job('PAYMENT_PENDING', { type: 'VENDOR', id: vendorId });
    const invoice = await invoiceFor(sr, 1000);
    await payCash(invoice.id, 1000, vendorTech).expect(201);

    let settlement = null;
    for (let i = 0; i < 50 && !settlement; i++) {
      settlement = await VendorInvoiceModel.findOne({ serviceRequestIds: sr._id }).lean();
      if (!settlement) await new Promise((r) => setTimeout(r, 100));
    }
    expect(settlement).toMatchObject({
      status: 'PENDING', autoCreated: true, amount: -100,
      commissionBreakup: { grossAmount: 1000, commissionAmount: 100, cashKept: 1000, netPayable: -100 },
    });
    // Vendor cash is settled through the vendor, never listed as staff cash.
    const cash = await request(app).get('/api/v1/cash-collections').set('Authorization', bearer(admin)).expect(200);
    expect(cash.body.data.items).toHaveLength(0);

    // Catch-up for jobs paid before this existed.
    await VendorInvoiceModel.deleteMany({});
    const sync = await request(app).post('/api/v1/vendor-invoices/sync').set('Authorization', bearer(admin)).expect(200);
    expect(sync.body.data.created).toHaveLength(1);
    const again = await request(app).post('/api/v1/vendor-invoices/sync').set('Authorization', bearer(admin)).expect(200);
    expect(again.body.data.created).toHaveLength(0);
    await request(app).post('/api/v1/vendor-invoices/sync').set('Authorization', bearer(vendorTech)).expect(403);
  });

  it('an old estimate can no longer be signed once the job is billed', async () => {
    const sr = await job('PAYMENT_PENDING');
    const est = await EstimateModel.create({
      number: 'EST-OLD', customerId: customer._id, branchId: branch._id, serviceRequestId: sr._id, financialYear: '2026-27',
      items: [{ description: 'Repair', qty: 1, unitPrice: 302, lineTotal: 302 }], subtotal: 302, total: 302, status: 'SHARED',
    });
    const res = await request(app).post(`/api/v1/estimates/${est.id}/approve-on-site`).set('Authorization', bearer(tech))
      .send({ signatureUrl: 'https://files.example/sign.png' }).expect(409);
    expect(JSON.stringify(res.body)).toContain('JOB_ALREADY_BILLED');
    expect((await EstimateModel.findById(est._id).lean())?.status).toBe('SHARED');
  });
});
