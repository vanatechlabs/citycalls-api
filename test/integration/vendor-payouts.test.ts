import fs from 'fs';
import path from 'path';
import ExcelJS from 'exceljs';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../../src/app';
import { loadPermissionCache } from '../../src/lib/permissionCache';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import { permissionMigrations } from '../../src/migrations/permissions.migrations';
import { ActivityLogModel } from '../../src/modules/audit/activityLog.model';
import { ServiceModel } from '../../src/modules/catalog/catalog.model';
import { MasterModel } from '../../src/modules/config/master.model';
import { RolePermissionModel } from '../../src/modules/config/rolePermissions.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { FileModel } from '../../src/modules/files/files.model';
import { CreditNoteModel } from '../../src/modules/finance/creditDebitNotes.model';
import { issueCreditNote } from '../../src/modules/finance/creditDebitNotes.service';
import { EstimateModel } from '../../src/modules/finance/estimates.model';
import { createEstimate } from '../../src/modules/finance/estimates.service';
import { InvoiceModel } from '../../src/modules/finance/invoices.model';
import { createDirectInvoice } from '../../src/modules/finance/invoices.service';
import { PaymentReceiptModel } from '../../src/modules/finance/paymentReceipts.model';
import { generateProformaFromServiceRequest } from '../../src/modules/finance/proformaInvoices.service';
import { VendorBankChangeModel } from '../../src/modules/onboarding/bankChange.model';
import { BranchModel } from '../../src/modules/organization/organization.model';
import { safeCell } from '../../src/modules/payouts/payoutExport';
import { holdPayoutForReopenedJob } from '../../src/modules/payouts/payoutReversals';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { UserModel } from '../../src/modules/users/users.model';
import { VendorInvoiceModel, VendorPayoutModel } from '../../src/modules/vendors/vendorFinance.model';
import { autoSettleVendorJob, syncVendorSettlements } from '../../src/modules/vendors/vendorFinance.service';
import { VendorModel } from '../../src/modules/vendors/vendors.model';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/realtime', () => ({ emitServiceRequestStatusChanged: jest.fn(), emitServiceRequestAssigned: jest.fn(), emitGateAccessChanged: jest.fn(), emitTechnicianLocationUpdated: jest.fn(), emitNotificationNew: jest.fn() }));
jest.mock('../../src/lib/pdfGenerator', () => ({ generateDocumentPdf: jest.fn(async () => '/doc.pdf') }));

// Vendor money, end to end over HTTP with the real roles and a real database.
describe('Vendor payouts', () => {
  jest.setTimeout(180000);
  const app = createApp();
  let db: MongoMemoryReplSet;
  let numbers = 0;
  const person = (role: string, extra: Partial<AccessTokenPayload> = {}) => ({ sub: new Types.ObjectId().toString(), role, ...extra }) as AccessTokenPayload;
  const superAdmin = person('SUPER_ADMIN');
  const anita = person('FINANCE_EXECUTIVE');
  const bharat = person('ACCOUNTANT');
  const viewer = person('BRANCH_MANAGER');
  let owner: AccessTokenPayload;
  let otherOwner: AccessTokenPayload;
  let vendorId: string;
  let otherVendorId: string;
  let customer: InstanceType<typeof CustomerModel>;
  let branch: InstanceType<typeof BranchModel>;
  let repair: InstanceType<typeof ServiceModel>;

  const as = (who: AccessTokenPayload) => {
    const auth = 'Bearer ' + signAccessToken(who);
    return {
      get: (url: string, query = {}) => request(app).get(`/api/v1${url}`).query(query).set('Authorization', auth),
      post: (url: string, body = {}) => request(app).post(`/api/v1${url}`).set('Authorization', auth).send(body),
      patch: (url: string, body = {}) => request(app).patch(`/api/v1${url}`).set('Authorization', auth).send(body),
    };
  };
  const codes = (res: request.Response) => JSON.stringify(res.body);

  beforeAll(async () => {
    db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(db.getUri());
    await Promise.all([InvoiceModel, ServiceRequestModel, VendorInvoiceModel, VendorPayoutModel, RolePermissionModel, ActivityLogModel, CreditNoteModel, FileModel].map((m) => (m as typeof FileModel).init()));
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });

  beforeEach(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
    const see = (role: string, dataScope: string) => ({ role, module: 'vendors', action: 'viewFinancial', dataScope });
    // As seeded: the office roles work with customer bills too.
    const bills = (role: string, dataScope: string) => ['view', 'edit'].map((action) => ({ role, module: 'finance', action, dataScope }));
    await RolePermissionModel.create([...bills('SUPER_ADMIN', 'ALL'), ...bills('FINANCE_EXECUTIVE', 'BRANCH'), see('SUPER_ADMIN', 'ALL'), see('ADMIN', 'ALL'), see('FINANCE_EXECUTIVE', 'ALL'), see('ACCOUNTANT', 'ALL'), see('BRANCH_MANAGER', 'BRANCH'), see('VENDOR_OWNER', 'VENDOR'), see('VENDOR_MANAGER', 'VENDOR')]);
    for (const migration of permissionMigrations) await migration.up();
    await loadPermissionCache();

    const bank = (accountNumber: string) => ({ accountNumber, ifsc: 'TEST0000001', accountHolderName: 'Test Holder' });
    const [vendor, other] = await VendorModel.create([
      { companyName: 'Cool Fix', commissionModel: 'FIXED', commissionRate: 20, bankDetails: bank('000011112222'), kyc: { bank: { status: 'VERIFIED' } } },
      { companyName: '=HYPERLINK("http://bad.example","Click")', commissionModel: 'FIXED', commissionRate: 10, bankDetails: bank('999988887777') },
    ]);
    vendorId = vendor.id; otherVendorId = other.id;
    owner = person('VENDOR_OWNER', { vendorId });
    otherOwner = person('VENDOR_OWNER', { vendorId: otherVendorId });
    const user = (who: AccessTokenPayload, name: string) => ({ _id: who.sub, name, mobile: `90000${String(10000 + ++numbers)}`, passwordHash: 'x', role: who.role, status: 'ACTIVE', ...(who.vendorId ? { vendorId: who.vendorId } : {}) });
    await UserModel.create([user(superAdmin, 'Super'), user(anita, 'Anita'), user(bharat, 'Bharat'), user(viewer, 'Viewer'), user(owner, 'Owner'), user(otherOwner, 'Other owner')]);
    customer = await CustomerModel.create({ name: 'Customer', contacts: [{ mobile: '9000000001', isPrimary: true }] });
    const category = await MasterModel.create({ masterType: 'SERVICE_CATEGORY', key: 'HOME_APPLIANCES', label: 'Home Appliances' });
    branch = await BranchModel.create({ name: 'Branch', code: 'TEST', active: true, coverage: { pinCodes: ['110001'] }, serviceCategoryIds: [category._id], registeredAddress: { state: 'Delhi' } });
    repair = await ServiceModel.create({ name: 'Washing machine repair', categoryId: category._id, active: true, pricing: { basePrice: 999 } });
  });

  /** A finished job with a paid customer bill. */
  async function paidJob(total = 1180, vendor = vendorId, extra: Record<string, unknown> = {}) {
    const n = ++numbers;
    const job = await ServiceRequestModel.create({
      number: `CC${n}`, customerId: customer._id, branchId: branch._id, serviceId: repair._id, addressSnapshot: { line1: 'Test', city: 'Delhi', state: 'Delhi', pinCode: '110001' },
      source: 'CUSTOMER_APP', createdBy: superAdmin.sub, status: 'PAID', assigneeType: 'VENDOR', assigneeId: vendor, ...extra,
    });
    const tax = Math.round(total * 18 / 1.18) / 100;
    const bill = await InvoiceModel.create({
      number: `INV-${n}`, customerId: customer._id, branchId: branch._id, serviceRequestId: job._id, financialYear: '2026-27',
      items: [{ description: 'Repair', qty: 1, unitPrice: total, lineTotal: total }], subtotal: total - tax, taxBreakup: { cgst: tax / 2, sgst: tax / 2, igst: 0 }, total, amountPaid: total, status: 'PAID',
    });
    return { job, bill };
  }
  async function settled(total = 1180, vendor = vendorId) {
    const made = await paidJob(total, vendor);
    expect(await autoSettleVendorJob(made.job.id, superAdmin)).toMatchObject({ created: true });
    return { ...made, invoice: (await VendorInvoiceModel.findOne({ serviceRequestIds: made.job._id }))! };
  }
  /** Approved by Anita and put in a payout, ready for Bharat to pay. */
  async function readyToPay(total = 1180, vendor = vendorId) {
    const made = await settled(total, vendor);
    await as(anita).patch(`/vendor-invoices/${made.invoice.id}/approve`).expect(200);
    const res = await as(anita).post('/vendor-payouts', { vendorId: vendor, vendorInvoiceIds: [made.invoice.id] }).expect(201);
    return { ...made, payoutId: res.body.data._id as string };
  }
  async function paid(total = 1180) {
    const made = await readyToPay(total);
    await as(bharat).patch(`/vendor-payouts/${made.payoutId}/mark-paid`, { reference: `UTR${++numbers}` }).expect(200);
    return made;
  }
  /** The repeat visit the reopen button makes. */
  async function reopen(job: { _id: unknown }, billing = 'NO_CHARGE', extra: Record<string, unknown> = {}) {
    await ServiceRequestModel.updateOne({ _id: job._id }, { $set: { status: 'REOPENED' } });
    const repeat = await ServiceRequestModel.create({
      number: `CC${++numbers}`, customerId: customer._id, branchId: branch._id, serviceId: repair._id, addressSnapshot: { line1: 'Test', city: 'Delhi', state: 'Delhi', pinCode: '110001' },
      source: 'REOPEN', createdBy: superAdmin.sub, status: 'NEW', isReopen: true, originalServiceRequestId: job._id, ...extra,
    });
    await ServiceRequestModel.collection.updateOne({ _id: repeat._id }, { $set: { billing } });
    return repeat;
  }
  const adjustment = (type: string, amount: number, more = {}) => ({ type, amount, reason: `Test ${type.toLowerCase()}`, idempotencyKey: '7f0c1f2e-4d5a-4a63-9a55-' + String(++numbers).padStart(12, '0'), ...more });

  describe('who may do what', () => {
    it('a vendor owner can see their own money but never approve, make, change or pay it', async () => {
      const { invoice } = await settled();
      const me = as(owner);
      expect((await me.get('/vendor-invoices').expect(200)).body.data).toHaveLength(1);
      await me.patch(`/vendor-invoices/${invoice.id}/approve`).expect(403);
      await me.post('/vendor-invoices/bulk-approve', { ids: [invoice.id] }).expect(403);
      await me.post('/vendor-invoices', { vendorId, serviceRequestIds: [String(invoice.serviceRequestIds[0])], grossAmount: 1 }).expect(403);
      await me.post('/vendor-payouts', { vendorId, vendorInvoiceIds: [invoice.id] }).expect(403);
      await me.post(`/payouts/${invoice.id}/adjustments`, adjustment('BONUS', 500)).expect(403);
      await me.post(`/payouts/${invoice.id}/release`).expect(403);
      for (const url of ['/payouts', '/payouts/summary', '/payouts/reconciliation', '/payouts/export', `/payouts/${invoice.id}`]) await me.get(url).expect(403);
      expect((await VendorInvoiceModel.findById(invoice.id))?.status).toBe('PENDING');

      await as(anita).patch(`/vendor-invoices/${invoice.id}/approve`).expect(200);
      const payout = (await as(anita).post('/vendor-payouts', { vendorId, vendorInvoiceIds: [invoice.id] }).expect(201)).body.data;
      await me.patch(`/vendor-payouts/${payout._id}/mark-paid`, { reference: 'SELF' }).expect(403);
      await me.post(`/payouts/${payout._id}/processing`).expect(403);
      expect((await VendorPayoutModel.findById(payout._id))?.status).toBe('PENDING');
    });

    it('a login tied to a vendor stays shut out even when its role is given every right', async () => {
      const { invoice, payoutId } = await readyToPay();
      await RolePermissionModel.create(['viewFinancial', 'approvePayout', 'markPayoutPaid'].map((action) => ({ role: 'PARTNER_HELPER', module: 'vendors', action, dataScope: 'ALL' })));
      await loadPermissionCache();
      const helper = person('PARTNER_HELPER', { vendorId });
      await UserModel.create({ _id: helper.sub, name: 'Helper', mobile: '9000099999', passwordHash: 'x', role: helper.role, status: 'ACTIVE', vendorId });
      await as(helper).patch(`/vendor-invoices/${invoice.id}/approve`).expect(403);
      await as(helper).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'SELF' }).expect(403);
      await as(helper).get('/payouts').expect(403);
    });

    it('someone who may only look can neither approve nor pay', async () => {
      const { invoice } = await settled();
      const list = await as(viewer).get('/payouts/summary').expect(200);
      expect(list.body.data.can).toEqual({ approve: false, pay: false });
      expect((await as(viewer).get(`/payouts/${invoice.id}`).expect(200)).body.data.actions).toEqual([]);
      await as(viewer).patch(`/vendor-invoices/${invoice.id}/approve`).expect(403);
      await as(viewer).post(`/payouts/${invoice.id}/hold`, { reason: 'No reason' }).expect(403);
    });

    it('whoever approved a payout can’t record it as paid; a Super Admin can, and that is written down', async () => {
      const { payoutId } = await readyToPay();
      const detail = (await as(anita).get(`/payouts/${payoutId}`).expect(200)).body.data;
      expect(detail.payBlockedReason).toMatch(/someone else/);
      const refused = await as(anita).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR-A' }).expect(403);
      expect(codes(refused)).toContain('APPROVER_CANNOT_PAY');
      expect((await as(bharat).get(`/payouts/${payoutId}`)).body.data.payBlockedReason).toBeUndefined();
      const done = await as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR-A' }).expect(200);
      expect(done.body.data).toMatchObject({ status: 'PAID', reference: 'UTR-A', paidBy: bharat.sub });
      expect(done.body.data.sameApprover).toBeUndefined();

      const own = await settled();
      await as(superAdmin).patch(`/vendor-invoices/${own.invoice.id}/approve`).expect(200);
      const mine = (await as(superAdmin).post('/vendor-payouts', { vendorId, vendorInvoiceIds: [own.invoice.id] }).expect(201)).body.data._id;
      await as(superAdmin).patch(`/vendor-payouts/${mine}/mark-paid`, { reference: 'UTR-B' }).expect(200);
      const after = (await as(superAdmin).get(`/payouts/${mine}`).expect(200)).body.data;
      expect(after.sameApprover).toBe(true);
      expect(after.history.at(-1)).toMatchObject({ action: 'PAID', by: { name: 'Super' }, note: expect.stringContaining('Super Admin') });
    });
  });

  describe('making and paying a payout', () => {
    it('a double click on approve and on "make payout" makes one payout', async () => {
      const { invoice } = await settled();
      const approvals = await Promise.all([1, 2, 3].map(() => as(anita).patch(`/vendor-invoices/${invoice.id}/approve`)));
      expect(approvals.some((res) => res.status === 200)).toBe(true);
      const made = await Promise.all([1, 2, 3, 4].map(() => as(anita).post('/vendor-payouts', { vendorId, vendorInvoiceIds: [invoice.id] })));
      expect(made.filter((res) => res.status === 201)).toHaveLength(1);
      expect(made.filter((res) => res.status === 409)).toHaveLength(3);
      expect(await VendorPayoutModel.countDocuments()).toBe(1);
      expect(await ActivityLogModel.countDocuments({ entityType: 'VENDOR_INVOICE', entityId: invoice._id, action: 'APPROVED' })).toBe(1);
    });

    it('two people paying at once: the first reference stands, and it is recorded once', async () => {
      const { payoutId, invoice } = await readyToPay();
      const results = await Promise.all([
        as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR-ONE' }),
        as(superAdmin).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR-TWO' }),
      ]);
      expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
      const payout = (await VendorPayoutModel.findById(payoutId))!;
      expect(payout.reference).toBe(results[0].status === 200 ? 'UTR-ONE' : 'UTR-TWO');
      expect((await VendorInvoiceModel.findById(invoice.id))?.status).toBe('PAID');
      expect(await ActivityLogModel.countDocuments({ entityType: 'VENDOR_PAYOUT', entityId: payout._id, action: 'PAID' })).toBe(1);
      // The same person pressing again gets the same answer, not a second record.
      await as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: payout.reference }).expect(200);
      expect(await ActivityLogModel.countDocuments({ entityId: payout._id, action: 'PAID' })).toBe(1);
    });

    it('needs a real reference, a date that isn’t in the future, proof that exists and the amount that was shown', async () => {
      const { payoutId } = await readyToPay();
      const pay = (body: object) => as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, body);
      await pay({ reference: '   ' }).expect(422);
      await pay({ paidAt: new Date() }).expect(422);
      expect(codes(await pay({ reference: 'UTR1', paidAt: new Date(Date.now() + 3 * 86_400_000) }).expect(409))).toContain('DATE_IN_FUTURE');
      expect(codes(await pay({ reference: 'UTR1', evidenceFileId: new Types.ObjectId().toString() }).expect(409))).toContain('EVIDENCE_NOT_FOUND');
      expect(codes(await pay({ reference: 'UTR1', expectedAmount: 1 }).expect(409))).toContain('AMOUNT_CHANGED');
      const file = await FileModel.create({ key: 'slip.pdf', url: '/uploads/slip.pdf', provider: 'LOCAL', category: 'INVOICE_ATTACHMENT', entityType: 'VENDOR_PAYOUT', entityId: payoutId, uploadedBy: bharat.sub, mimeType: 'application/pdf', sizeBytes: 10 });
      await pay({ reference: 'UTR1', paidAt: '2026-12-01', evidenceFileId: file.id, note: 'Paid from the main account', expectedAmount: 944 }).expect(200);
      const detail = (await as(anita).get(`/payouts/${payoutId}`).expect(200)).body.data;
      expect(detail).toMatchObject({ state: 'PAID', reference: 'UTR1', paidAt: '2026-12-01T00:00:00.000Z', note: 'Paid from the main account', evidence: { mimeType: 'application/pdf' }, paidBy: 'Bharat' });
    });

    it('the payment proof is a private file: the office opens it through the payout, nobody else', async () => {
      const { payoutId } = await readyToPay();
      const slip = Buffer.from('%PDF-1.4 made-up bank slip');
      const upload = (who: typeof anita, body: Buffer) => request(app).post(`/api/v1/payouts/${payoutId}/proof`).set('Authorization', `Bearer ${signAccessToken(who)}`).attach('file', body, 'slip.pdf');
      await upload(viewer, slip).expect(403);
      await upload(bharat, Buffer.from('not a document')).expect(422);
      expect(codes(await upload(bharat, Buffer.concat([slip, Buffer.alloc(10 * 1024 * 1024)])).expect(422))).toContain('FILE_TOO_LARGE');
      const { fileId } = (await upload(bharat, slip).expect(201)).body.data;
      const file = (await FileModel.findById(fileId))!;
      try {
        expect(file.key.startsWith('.private/')).toBe(true);
        await request(app).get(file.url).expect(404);
        await as(anita).get(`/payouts/${payoutId}/proof`).expect(404);
        await as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR9', evidenceFileId: fileId }).expect(200);
        const opened = await as(anita).get(`/payouts/${payoutId}/proof`).expect(200);
        expect(opened.headers).toMatchObject({ 'content-type': 'application/pdf', 'cache-control': 'private, no-store' });
        expect(Buffer.from(opened.body).equals(slip)).toBe(true);
        await as(owner).get(`/payouts/${payoutId}/proof`).expect(403);
        expect(await ActivityLogModel.countDocuments({ entityType: 'VENDOR_PAYOUT_PROOF', entityId: payoutId, action: 'PRIVATE_DOCUMENT_VIEWED' })).toBe(1);
        expect((await upload(bharat, slip).expect(409)).body.errors[0].code).toBe('PAYOUT_LOCKED');
        // The general file routes don't show, add or remove it, not even for a Super Admin.
        expect((await request(app).get('/api/v1/files').query({ entityType: 'VENDOR_PAYOUT', entityId: payoutId }).expect(200)).body.data).toEqual([]);
        await request(app).get(`/api/v1/files/${fileId}`).expect(404);
        const top = `Bearer ${signAccessToken(superAdmin)}`;
        await request(app).get(`/api/v1/files/${fileId}/content`).set('Authorization', top).expect(404);
        await request(app).delete(`/api/v1/files/${fileId}`).set('Authorization', top).expect(403);
        await request(app).post('/api/v1/files/upload').set('Authorization', top).field({ category: 'INVOICE_ATTACHMENT', entityType: 'VENDOR_PAYOUT', entityId: payoutId }).attach('file', slip, 'slip.pdf').expect(403);
        expect((await FileModel.findById(fileId))!.deletedAt).toBeUndefined();
      } finally {
        fs.rmSync(path.join(__dirname, '../../uploads/.private/test/VENDOR_PAYOUT', payoutId), { recursive: true, force: true });
      }
    });

    it('a paid record is locked: nothing changes it, and a correction goes on the next payout', async () => {
      const { payoutId, invoice } = await paid();
      const before = await VendorPayoutModel.findById(payoutId).lean();
      expect(codes(await as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'OTHER' }).expect(409))).toContain('PAYOUT_ALREADY_PAID');
      for (const [who, path, body] of [[anita, 'hold', { reason: 'Wait please' }], [bharat, 'processing', {}], [bharat, 'fail', { reason: 'Bounced' }], [bharat, 'retry', {}], [anita, 'adjustments', adjustment('BONUS', 50)]] as const) {
        expect(codes(await as(who).post(`/payouts/${payoutId}/${path}`, body).expect(409))).toContain('PAYOUT_LOCKED');
      }
      for (const id of [payoutId, invoice.id]) expect(codes(await as(anita).post(`/payouts/${id}/adjustments`, adjustment('DEDUCTION', 50)).expect(409))).toContain('PAYOUT_LOCKED');
      await as(anita).post(`/payouts/${invoice.id}/reject`, { reason: 'Too late' }).expect(409);
      expect(await VendorPayoutModel.findById(payoutId).lean()).toEqual(before);

      const correction = await as(anita).post(`/payouts/${payoutId}/adjustments`, adjustment('CORRECTION', -100.5, { onNextPayout: true })).expect(201);
      expect(correction.body.data).toMatchObject({ amount: -100.5, onNextPayout: true });
      expect(await VendorPayoutModel.findById(payoutId).lean()).toEqual(before);
      const next = await readyToPay();
      const detail = (await as(bharat).get(`/payouts/${next.payoutId}`).expect(200)).body.data;
      expect(detail.calculation).toMatchObject({ vendorBase: 944, corrections: -100.5, net: 843.5, addsUp: true });
      expect(detail.amount).toBe(843.5);
    });

    it('hold, release, sent to the bank, failed and try again all leave their mark in the history', async () => {
      const { payoutId } = await readyToPay();
      await as(anita).post(`/payouts/${payoutId}/hold`, { reason: 'Bank details being checked' }).expect(200);
      expect(codes(await as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR' }).expect(409))).toContain('ON_HOLD');
      await as(anita).post(`/payouts/${payoutId}/release`, { note: 'Checked' }).expect(200);
      await as(bharat).post(`/payouts/${payoutId}/processing`).expect(200);
      expect(codes(await as(anita).post(`/payouts/${payoutId}/adjustments`, adjustment('BONUS', 10)).expect(409))).toContain('PAYOUT_PROCESSING');
      const failed = await as(bharat).post(`/payouts/${payoutId}/fail`, { reason: 'Account closed' }).expect(200);
      // Not paid, so the amount may still be corrected and the payout may still be held.
      expect(failed.body.data).toMatchObject({ state: 'FAILED', failure: { reason: 'Account closed' }, actions: ['retry', 'hold', 'adjust'] });
      await as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR' }).expect(409);
      await as(bharat).post(`/payouts/${payoutId}/retry`).expect(200);
      await as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR-SECOND' }).expect(200);
      const { history } = (await as(bharat).get(`/payouts/${payoutId}`)).body.data;
      expect(history.filter((row: { about?: string }) => !row.about).map((row: { action: string }) => row.action)).toEqual(['CREATED', 'HELD', 'RELEASED', 'PROCESSING', 'FAILED', 'RETRY', 'PAID']);
      expect(history.find((row: { action: string }) => row.action === 'FAILED')).toMatchObject({ by: { name: 'Bharat' }, reason: 'Account closed' });
      expect(history.find((row: { action: string }) => row.action === 'APPROVED')).toMatchObject({ by: { name: 'Anita' }, amount: 944 });
      expect(await VendorPayoutModel.countDocuments()).toBe(1);
    });

    it('a rejected invoice leaves the payable list and can be looked at again', async () => {
      const { invoice } = await settled();
      await as(anita).post(`/payouts/${invoice.id}/reject`, { reason: 'Work not done' }).expect(200);
      await as(anita).patch(`/vendor-invoices/${invoice.id}/approve`).expect(409);
      await as(anita).post('/vendor-payouts', { vendorId, vendorInvoiceIds: [invoice.id] }).expect(409);
      expect(await autoSettleVendorJob(String(invoice.serviceRequestIds[0]), superAdmin)).toMatchObject({ created: false });
      await as(anita).post(`/payouts/${invoice.id}/release`).expect(200);
      await as(anita).patch(`/vendor-invoices/${invoice.id}/approve`).expect(200);
    });

    it('bulk approve stops when the total is no longer the one that was confirmed', async () => {
      const [a, b] = [await settled(1000), await settled(500)];
      const ids = [a.invoice.id, b.invoice.id];
      expect(codes(await as(anita).post('/vendor-invoices/bulk-approve', { ids, expectedTotal: 999 }).expect(409))).toContain('TOTAL_CHANGED');
      expect(await VendorInvoiceModel.countDocuments({ status: 'APPROVED' })).toBe(0);
      const done = await as(anita).post('/vendor-invoices/bulk-approve', { ids, expectedTotal: 1200 }).expect(200);
      expect(done.body.data.approved).toHaveLength(2);
    });
  });

  describe('adjustments and the calculation', () => {
    it('each adjustment is its own signed entry, once per form, and every line adds up', async () => {
      const { invoice, job } = await settled(1180);
      const bonus = adjustment('BONUS', 100.25);
      const twice = await Promise.all([1, 2].map(() => as(anita).post(`/payouts/${invoice.id}/adjustments`, bonus)));
      expect(twice.map((res) => res.status)).toEqual([201, 201]);
      expect(twice[0].body.data.id).toBe(twice[1].body.data.id);
      await as(anita).post(`/payouts/${invoice.id}/adjustments`, adjustment('DEDUCTION', 44.1)).expect(201);
      for (const bad of [adjustment('BONUS', 0), adjustment('DEDUCTION', -5), adjustment('BONUS', 1.005), adjustment('BONUS', 10, { reason: ' ' }), adjustment('REFUND', 10)]) await as(anita).post(`/payouts/${invoice.id}/adjustments`, bad).expect(422);

      const detail = (await as(anita).get(`/payouts/${invoice.id}`).expect(200)).body.data;
      expect(detail.calculation).toEqual({
        jobAmount: 1180, taxes: 180, commissionRate: 20, commissionAmount: 236, vendorBase: 944, cashKept: 0,
        bonuses: 100.25, deductions: -44.1, corrections: 0, refunds: 0, adjustmentsTotal: 56.15, net: 1000.15, addsUp: true,
      });
      expect(detail.lines).toEqual([expect.objectContaining({ jobNumber: job.number, service: 'Washing machine repair', jobAmount: 1180, taxes: 180, commissionRate: 20, commissionAmount: 236, net: 944 })]);
      expect(detail.adjustmentEntries).toEqual([expect.objectContaining({ type: 'BONUS', amount: 100.25, by: 'Anita' }), expect.objectContaining({ type: 'DEDUCTION', amount: -44.1 })]);
      expect(detail.bank).toEqual({ state: 'VERIFIED', changePending: false, account: '••••2222', ifsc: 'TEST0000001', holder: 'Test Holder' });
      await VendorBankChangeModel.create({ vendorId, source: 'PARTNER', requestedBy: owner.sub, accountSealed: 'sealed', accountMasked: '••••9999', ifsc: 'TEST0000002', accountHolderName: 'New Holder' });
      // Until finance approves the new account, the old one is the one to pay.
      expect((await as(anita).get(`/payouts/${detail.id}`).expect(200)).body.data.bank).toMatchObject({ changePending: true, account: '••••2222' });
      // The job's own figures were never edited.
      expect((await VendorInvoiceModel.findById(invoice.id))?.amount).toBe(944);

      // They travel with the invoice, in the list, the payout and the bank amount.
      const row = (await as(anita).get('/payouts').expect(200)).body.data;
      expect(row).toHaveLength(1);
      expect(row[0]).toMatchObject({ amount: 1000.15, adjustments: 56.15, state: 'PENDING', jobNumbers: [job.number] });
      await as(anita).patch(`/vendor-invoices/${invoice.id}/approve`).expect(200);
      const payout = (await as(anita).post('/vendor-payouts', { vendorId, vendorInvoiceIds: [invoice.id] }).expect(201)).body.data;
      expect(payout.amount).toBe(1000.15);
      // Whoever changed the amount counts as an approver of it.
      await as(bharat).post(`/payouts/${payout._id}/adjustments`, adjustment('BONUS', 1)).expect(201);
      expect(codes(await as(bharat).patch(`/vendor-payouts/${payout._id}/mark-paid`, { reference: 'X' }).expect(403))).toContain('APPROVER_CANNOT_PAY');
      expect((await VendorPayoutModel.findById(payout._id))?.amount).toBe(1001.15);
    });

    it('a vendor who kept the customer’s cash owes us: it can be settled alone, or with their other work', async () => {
      const kept = await paidJob(1000);
      await PaymentReceiptModel.create({ number: `RC-${++numbers}`, invoiceId: kept.bill._id, idempotencyKey: `k${numbers}`, customerId: customer._id, branchId: branch._id, financialYear: '2026-27', amount: 1000, method: 'CASH', collectedBy: owner.sub });
      expect(await autoSettleVendorJob(kept.job.id, superAdmin)).toMatchObject({ created: true });
      const owes = (await VendorInvoiceModel.findOne({ serviceRequestIds: kept.job._id }))!;
      expect(owes.amount).toBe(-200);
      const other = await settled(1000);
      await as(anita).post('/vendor-invoices/bulk-approve', { ids: [owes.id, other.invoice.id], expectedTotal: 600 }).expect(200);
      const detail = (await as(anita).get(`/payouts/${owes.id}`).expect(200)).body.data;
      expect(detail.actions).toContain('createPayout');
      expect(detail.calculation).toMatchObject({ jobAmount: 1000, commissionAmount: 200, vendorBase: 800, cashKept: 1000, net: -200, addsUp: true });
      const together = (await as(anita).post('/vendor-payouts', { vendorId, vendorInvoiceIds: [owes.id, other.invoice.id] }).expect(201)).body.data;
      expect(together.amount).toBe(600);

      // A deduction by itself is no payout: it waits for the vendor's next one.
      const waiting = (await as(anita).post('/payouts/adjustments', adjustment('DEDUCTION', 50, { vendorId })).expect(201)).body.data;
      expect((await as(anita).get(`/payouts/${waiting.id}`)).body.data.actions).not.toContain('createPayout');
    });

    it('several jobs at different amounts: lines, commission and net agree to the paisa', async () => {
      const made = [await settled(333.33), await settled(1999.99), await settled(0.05), await settled(748.37)];
      const ids = made.map((row) => row.invoice.id);
      await as(anita).post('/vendor-invoices/bulk-approve', { ids }).expect(200);
      const payout = (await as(anita).post('/vendor-payouts', { vendorId, vendorInvoiceIds: ids }).expect(201)).body.data;
      const { calculation, lines, amount } = (await as(bharat).get(`/payouts/${payout._id}`).expect(200)).body.data;
      const paise = (key: string) => lines.reduce((sum: number, line: Record<string, number>) => sum + Math.round(line[key] * 100), 0);
      expect(paise('jobAmount')).toBe(Math.round(calculation.jobAmount * 100));
      expect(paise('commissionAmount')).toBe(Math.round(calculation.commissionAmount * 100));
      expect(paise('net')).toBe(Math.round(amount * 100));
      expect(calculation).toMatchObject({ net: amount, addsUp: true });
    });
  });

  describe('refunds and free repeat visits', () => {
    const refund = async (bill: { id: string }, amount: number) => { await issueCreditNote({ invoiceId: bill.id, amount, reason: 'Unhappy' }, superAdmin); };

    it('a refund before payment takes the vendor’s share off the same invoice', async () => {
      const { invoice, bill } = await settled(1000);
      await refund(bill, 500);
      const { calculation, amount } = (await as(anita).get(`/payouts/${invoice.id}`)).body.data;
      expect(amount).toBe(400);
      expect(calculation).toMatchObject({ vendorBase: 800, refunds: -400, net: 400, addsUp: true });
    });

    it('a refund after payment becomes one clear deduction on the next payout', async () => {
      const { payoutId, bill } = await paid(1000);
      const before = await VendorPayoutModel.findById(payoutId).lean();
      await refund(bill, 1000);
      expect(await VendorPayoutModel.findById(payoutId).lean()).toEqual(before);
      const waiting = await VendorInvoiceModel.find({ kind: 'ADJUSTMENT' });
      expect(waiting).toHaveLength(1);
      expect(waiting[0]).toMatchObject({ amount: -800, status: 'APPROVED', adjustment: { type: 'REFUND' } });
      expect(waiting[0].adjustment?.reason).toMatch(/refunded to the customer/);
      const summary = (await as(anita).get('/payouts/summary')).body.data;
      expect(summary.waitingForNextPayout).toEqual([{ vendorId, count: 1, amount: -800 }]);

      const next = await readyToPay(2000);
      const detail = (await as(bharat).get(`/payouts/${next.payoutId}`)).body.data;
      expect(detail.calculation).toMatchObject({ vendorBase: 1600, refunds: -800, net: 800, addsUp: true });
      await as(bharat).patch(`/vendor-payouts/${next.payoutId}/mark-paid`, { reference: 'UTR-NEXT' }).expect(200);
      // Taken once, never again.
      const third = await readyToPay(1000);
      expect((await VendorPayoutModel.findById(third.payoutId))?.amount).toBe(800);
    });

    it('a no-charge reopen never makes a second payout for the job, and holds the first one', async () => {
      const { job, invoice, payoutId } = await readyToPay(1000);
      const repeat = await reopen(job);
      expect(await holdPayoutForReopenedJob(job.id, superAdmin)).toMatchObject({ source: 'REOPEN' });
      expect(codes(await as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR' }).expect(409))).toContain('ON_HOLD');

      // The repeat visit is finished; even with a bill on it nothing is paid for it.
      await ServiceRequestModel.updateOne({ _id: repeat._id }, { $set: { status: 'PAID', assigneeType: 'VENDOR', assigneeId: vendorId } });
      await InvoiceModel.create({ number: `INV-${++numbers}`, customerId: customer._id, branchId: branch._id, serviceRequestId: repeat._id, financialYear: '2026-27', items: [], subtotal: 0, total: 0, status: 'PAID' });
      expect(await autoSettleVendorJob(repeat.id, superAdmin)).toMatchObject({ created: false, reason: expect.stringContaining('free repeat visit') });
      await syncVendorSettlements(superAdmin);
      expect(await VendorInvoiceModel.countDocuments({ kind: 'JOB' })).toBe(1);
      expect(await VendorPayoutModel.countDocuments()).toBe(1);

      await as(anita).post(`/payouts/${payoutId}/release`, { note: 'Same vendor fixed it' }).expect(200);
      expect(await holdPayoutForReopenedJob(job.id, superAdmin)).toBeNull();
      await as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR' }).expect(200);
      expect((await VendorInvoiceModel.findById(invoice.id))?.status).toBe('PAID');
    });

    it('nobody has to tell us about a reopen: approving or paying finds it', async () => {
      const first = await settled(1000);
      await reopen(first.job);
      expect(codes(await as(anita).patch(`/vendor-invoices/${first.invoice.id}/approve`).expect(409))).toContain('ON_HOLD');
      const second = await readyToPay(1000);
      await reopen(second.job);
      expect(codes(await as(bharat).patch(`/vendor-payouts/${second.payoutId}/mark-paid`, { reference: 'UTR' }).expect(409))).toContain('ON_HOLD');
    });

    it('reopened free of charge after it was paid: one entry waits for the office, and a deduction there comes off the next payout', async () => {
      const { job, payoutId } = await paid(1000);
      await reopen(job);
      await holdPayoutForReopenedJob(job.id, superAdmin);
      await holdPayoutForReopenedJob(job.id, superAdmin);
      const held = (await as(anita).get('/payouts', { state: 'ON_HOLD' }).expect(200)).body.data;
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({ type: 'ADJUSTMENT', amount: 0, reason: expect.stringContaining('₹800') });
      expect((await VendorPayoutModel.findById(payoutId))?.status).toBe('PAID');
      await as(anita).post(`/payouts/${held[0].id}/adjustments`, adjustment('DEDUCTION', 800)).expect(201);
      const next = await readyToPay(2000);
      expect((await VendorPayoutModel.findById(next.payoutId))?.amount).toBe(800);
    });

    it('nothing can be charged to the customer on a free repeat visit; a chargeable one is billed as usual', async () => {
      const { job } = await paidJob(1000);
      const free = await reopen(job);
      const estimate = (serviceRequestId: string, unitPrice: number) => createEstimate({ customerId: customer.id, branchId: branch.id, serviceRequestId, items: [{ description: 'Part', qty: 1, unitPrice }] }, superAdmin);
      await expect(estimate(free.id, 500)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('free repeat visit') });
      expect(await EstimateModel.countDocuments()).toBe(0);
      // An estimate from before the visit was made free can't become a bill either.
      await EstimateModel.create({ number: 'EST-OLD', kind: 'PRIMARY', serviceRequestId: free._id, customerId: customer._id, branchId: branch._id, financialYear: '2026-27', items: [{ description: 'Part', qty: 1, unitPrice: 500, lineTotal: 500 }], subtotal: 500, total: 500, status: 'APPROVED' });
      await expect(createDirectInvoice({ customerId: customer.id, branchId: branch.id, serviceRequestId: free.id, items: [] }, superAdmin)).rejects.toMatchObject({ statusCode: 409 });
      await expect(generateProformaFromServiceRequest(free.id, superAdmin)).rejects.toMatchObject({ statusCode: 409 });
      expect(await InvoiceModel.countDocuments({ serviceRequestId: free._id })).toBe(0);

      const charged = await reopen((await paidJob(1000)).job, 'CHARGEABLE');
      expect((await estimate(charged.id, 500)).total).toBe(500);
    });

    it('a chargeable repeat visit leaves the first payout alone', async () => {
      const { job, payoutId } = await readyToPay(1000);
      await reopen(job, 'CHARGEABLE');
      await as(bharat).patch(`/vendor-payouts/${payoutId}/mark-paid`, { reference: 'UTR' }).expect(200);
    });
  });

  describe('list, statement, check and Excel', () => {
    it('searches, filters and counts invoices and payouts in one list', async () => {
      const waiting = await settled(1000);
      const ready = await readyToPay(2000);
      const done = await paid(3000);
      const theirs = await settled(500, otherVendorId);
      await as(anita).post(`/payouts/${theirs.invoice.id}/hold`, { reason: 'Check the photos' }).expect(200);
      const list = async (query = {}) => (await as(viewer).get('/payouts', query).expect(200)).body;
      const ids = async (query = {}) => (await list(query)).data.map((row: { id: string }) => row.id).sort();
      expect(await ids()).toEqual([waiting.invoice.id, ready.payoutId, done.payoutId, theirs.invoice.id].sort());
      expect(await ids({ state: 'PENDING' })).toEqual([waiting.invoice.id]);
      expect(await ids({ state: 'APPROVED' })).toEqual([ready.payoutId]);
      expect(await ids({ state: 'PAID' })).toEqual([done.payoutId]);
      expect(await ids({ state: 'ON_HOLD' })).toEqual([theirs.invoice.id]);
      expect(await ids({ q: ready.job.number })).toEqual([ready.payoutId]);
      expect(await ids({ q: 'cool fix' })).toHaveLength(3);
      expect(await ids({ vendorId: otherVendorId })).toEqual([theirs.invoice.id]);
      expect(await ids({ businessCategory: 'HOME_APPLIANCES' })).toHaveLength(4);
      expect(await ids({ businessCategory: 'PEST_CONTROL' })).toHaveLength(0);
      expect(await ids({ from: '2020-01-01', to: '2020-02-01' })).toHaveLength(0);
      await as(viewer).get('/payouts', { from: '2026-02-01', to: '2026-01-01' }).expect(422);
      expect((await list({ limit: 3, page: 2 })).meta).toMatchObject({ total: 4, page: 2 });
      expect((await list({ limit: 3, page: 2 })).data).toHaveLength(1);

      const { data } = (await as(bharat).get('/payouts/summary').expect(200)).body;
      expect(data).toMatchObject({
        PENDING: { count: 1, amount: 800 }, APPROVED: { count: 1, amount: 1600 }, ON_HOLD: { count: 1, amount: 450 }, FAILED: { count: 0, amount: 0 },
        PAID_THIS_MONTH: { count: 1, amount: 2400 }, readyToPay: { count: 1, amount: 1600 }, can: { approve: true, pay: true },
        categories: [{ key: 'HOME_APPLIANCES', label: 'HOME_APPLIANCES' }],
      });
      await MasterModel.create({ masterType: 'BUSINESS_CATEGORY', key: 'HOME_APPLIANCES', label: 'Appliance work' });
      expect((await as(bharat).get('/payouts/summary').expect(200)).body.data.categories).toEqual([{ key: 'HOME_APPLIANCES', label: 'Appliance work' }]);
    });

    it('a vendor reads its own statement only', async () => {
      await paid(1000);
      const late = await settled(500);
      await as(anita).patch(`/vendor-invoices/${late.invoice.id}/approve`).expect(200);
      const waiting = await settled(200);
      const mine = (await as(owner).get('/payouts/statement').expect(200)).body.data;
      expect(mine).toMatchObject({ vendor: { id: vendorId }, openingBalance: 0, earned: 1200, paid: 800, closingBalance: 400, waitingForApproval: { count: 1, amount: waiting.invoice.amount } });
      expect(mine.lines.map((line: { kind: string }) => line.kind)).toEqual(expect.arrayContaining(['JOB', 'PAYMENT']));
      await as(otherOwner).get('/payouts/statement', { vendorId }).expect(403);
      expect((await as(otherOwner).get('/payouts/statement').expect(200)).body.data).toMatchObject({ vendor: { id: otherVendorId }, lines: [] });
      expect((await as(anita).get('/payouts/statement', { vendorId }).expect(200)).body.data.closingBalance).toBe(400);
      await as(anita).get('/payouts/statement').expect(422);
    });

    it('what the office writes for itself never reaches the vendor app', async () => {
      const { payoutId } = await paid();
      await VendorPayoutModel.updateOne({ _id: payoutId }, { $set: { note: 'Office only' } });
      const invoices = JSON.stringify((await as(owner).get('/vendor-invoices').expect(200)).body.data);
      const payouts = JSON.stringify((await as(owner).get('/vendor-payouts').expect(200)).body.data);
      expect(invoices + payouts).not.toMatch(/approvedBy|paidBy|Office only|sourceKey/);
      expect(payouts).toContain('"status":"PAID"');
    });

    it('a clean set of books has no problems, and every planted fault is found without changing anything', async () => {
      const clean = await paid(1000);
      const report = async () => (await as(viewer).get('/payouts/reconciliation').expect(200)).body.data;
      expect((await report()).total).toBe(0);

      const missing = await paidJob(700);
      const unpaid = await settled(400);
      await as(anita).patch(`/vendor-invoices/${unpaid.invoice.id}/approve`).expect(200);
      const wrong = await settled(300);
      await VendorInvoiceModel.updateOne({ _id: wrong.invoice._id }, { $set: { amount: 9999 } });
      const rebilled = await settled(600);
      await InvoiceModel.updateOne({ _id: rebilled.bill._id }, { $set: { total: 650 } });
      const short = await readyToPay(800);
      await VendorPayoutModel.updateOne({ _id: short.payoutId }, { $set: { amount: 1 } });
      const same = await paid(900);
      await VendorPayoutModel.updateOne({ _id: same.payoutId }, { $set: { reference: ` ${(await VendorPayoutModel.findById(clean.payoutId))!.reference!.toLowerCase()} ` } });
      const blank = await paid(100);
      await VendorPayoutModel.updateOne({ _id: blank.payoutId }, { $unset: { reference: 1 } });
      const refunded = await settled(500);
      await CreditNoteModel.create({ number: 'CN-OLD', invoiceId: refunded.bill._id, customerId: customer._id, branchId: branch._id, financialYear: '2026-27', amount: 200, reason: 'Old', createdBy: superAdmin.sub });
      const free = await settled(250);
      await ServiceRequestModel.collection.updateOne({ _id: free.job._id }, { $set: { isReopen: true, billing: 'NO_CHARGE' } });
      // The database refuses these two today; older records could still hold them.
      await VendorInvoiceModel.collection.dropIndex('serviceRequestIds_1');
      await VendorPayoutModel.collection.dropIndex('vendorInvoiceIds_1');
      const twin = await VendorInvoiceModel.create({ number: 'VI-TWIN', vendorId, serviceRequestIds: [clean.job._id], amount: 800, status: 'DISPUTED', commissionBreakup: clean.invoice.commissionBreakup });
      const twinPayout = await VendorPayoutModel.create({ number: 'VP-TWIN', vendorId, vendorInvoiceIds: [clean.invoice._id], amount: 800 });

      const before = await Promise.all([VendorInvoiceModel.find().sort({ _id: 1 }).lean(), VendorPayoutModel.find().sort({ _id: 1 }).lean()]);
      const result = await report();
      const found = (code: string) => result.groups.find((group: { code: string }) => group.code === code).items;
      const numbersIn = (code: string) => found(code).map((item: { recordId: string }) => item.recordId);
      expect(found('JOB_NOT_INVOICED')).toEqual([expect.objectContaining({ jobNumber: missing.job.number, amount: 700, vendor: 'Cool Fix' })]);
      expect(numbersIn('NO_PAYOUT')).toEqual([unpaid.invoice.id]);
      expect(numbersIn('WRONG_AMOUNT').sort()).toEqual([wrong.invoice.id, rebilled.invoice.id, short.payoutId].sort());
      expect(found('DUPLICATE')).toHaveLength(3);
      expect(numbersIn('DUPLICATE')).toEqual(expect.arrayContaining([twin.id, twinPayout.id]));
      expect(numbersIn('NO_REFERENCE')).toEqual([blank.payoutId]);
      expect(numbersIn('REFUND_NOT_DEDUCTED')).toEqual([refunded.invoice.id]);
      expect(numbersIn('FREE_VISIT_BILLED')).toEqual([free.invoice.id]);
      expect(await Promise.all([VendorInvoiceModel.find().sort({ _id: 1 }).lean(), VendorPayoutModel.find().sort({ _id: 1 }).lean()])).toEqual(before);
      // A payout whose figures don't agree can't be paid.
      expect(codes(await as(bharat).patch(`/vendor-payouts/${short.payoutId}/mark-paid`, { reference: 'X' }).expect(409))).toContain('AMOUNT_MISMATCH');
      await VendorInvoiceModel.deleteOne({ _id: twin._id });
      await VendorPayoutModel.deleteOne({ _id: twinPayout._id });
      await Promise.all([VendorInvoiceModel.syncIndexes(), VendorPayoutModel.syncIndexes()]);
    });

    it('the Excel file hides account numbers unless the person records payments, and can’t run formulas', async () => {
      await settled(1000);
      await settled(500, otherVendorId);
      const download = (who: AccessTokenPayload, query = {}) => as(who).get('/payouts/export', query).buffer(true).parse((res, done) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => done(null, Buffer.concat(parts)));
      });
      const cells = async (body: Buffer) => {
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(body as never);
        const values: unknown[] = [];
        book.worksheets[0].eachRow((row) => row.eachCell((cell) => { values.push(cell.value); }));
        return values;
      };
      const masked = await cells((await download(viewer).expect(200)).body);
      expect(masked).toEqual(expect.arrayContaining(['Cool Fix', '••••2222', '••••7777', 800, 450]));
      expect(masked).not.toEqual(expect.arrayContaining(['000011112222']));
      expect(masked).toContain('\'=HYPERLINK("http://bad.example","Click")');
      expect(masked.some((value) => typeof value === 'object' && value !== null && ('formula' in value || 'hyperlink' in value))).toBe(false);

      await download(viewer, { accounts: 'full' }).expect(403);
      expect(await cells((await download(bharat, { accounts: 'full' }).expect(200)).body)).toEqual(expect.arrayContaining(['000011112222', '999988887777']));
      const logs = await ActivityLogModel.find({ action: 'EXPORTED' }).sort({ timestamp: 1 }).lean();
      expect(logs.map((log) => [String(log.userId), (log.newValue as { fullAccountNumbers: boolean }).fullAccountNumbers])).toEqual([[viewer.sub, false], [bharat.sub, true]]);
      expect(JSON.stringify(logs)).not.toContain('000011112222');
      expect(['=1+1', '+91', '-5', '@x', '\tx', ' =1', 'ok', 5].map(safeCell)).toEqual(["'=1+1", "'+91", "'-5", "'@x", "'\tx", "' =1", 'ok', 5]);
    });

    it('an invoice from before lines were saved still opens with its calculation', async () => {
      const { job, invoice } = await settled(1000);
      await VendorInvoiceModel.collection.updateOne({ _id: invoice._id }, { $unset: { lines: 1, kind: 1, businessCategories: 1 } });
      const detail = (await as(anita).get(`/payouts/${invoice.id}`).expect(200)).body.data;
      expect(detail.lines).toEqual([expect.objectContaining({ jobNumber: job.number, jobAmount: 1000, commissionAmount: 200, net: 800, derived: true })]);
      expect(detail.calculation).toMatchObject({ net: 800, addsUp: true });
    });
  });
});
