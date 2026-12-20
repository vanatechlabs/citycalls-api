import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../../src/app';
import { MasterModel } from '../../src/modules/config/master.model';
import { UserModel } from '../../src/modules/users/users.model';
import { ServiceModel } from '../../src/modules/catalog/catalog.model';
import { CustomerModel, CustomerProductModel } from '../../src/modules/customers/customers.model';
import { BranchModel } from '../../src/modules/organization/organization.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { BookingCheckoutModel } from '../../src/modules/service-requests/bookingCheckout.model';
import { InvoiceModel } from '../../src/modules/finance/invoices.model';
import { PaymentReceiptModel } from '../../src/modules/finance/paymentReceipts.model';
import { StorefrontConfigModel, StorefrontThemeModel } from '../../src/modules/customer-app/storefront/storefront.model';
import { createTheme, getPublicStorefront, updateStorefrontConfig, updateTheme } from '../../src/modules/customer-app/storefront/storefront.service';
import { confirmBookingCheckout, createBookingCheckout, finalizeBookingCheckout } from '../../src/modules/service-requests/bookingCheckout.service';
import { createServiceRequest } from '../../src/modules/service-requests/serviceRequests.service';
import { createDirectInvoice } from '../../src/modules/finance/invoices.service';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import * as razorpay from '../../src/lib/razorpayAdapter';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/realtime', () => ({ emitServiceRequestStatusChanged: jest.fn(), emitServiceRequestAssigned: jest.fn(), emitGateAccessChanged: jest.fn(), emitTechnicianLocationUpdated: jest.fn(), emitNotificationNew: jest.fn() }));
jest.mock('../../src/lib/pdfGenerator', () => ({ generateDocumentPdf: jest.fn(async () => '/receipt.pdf') }));
jest.mock('../../src/lib/permissionCache', () => ({ getDataScope: (role: string) => role === 'SUPER_ADMIN' ? 'ALL' : 'OWN' }));
jest.mock('../../src/lib/statusEngine', () => ({ assertValidTransition: jest.fn(), getAllowedTransitions: () => [] }));
jest.mock('../../src/lib/numbering', () => { let n = 0; return { getNextNumber: async () => `TEST-${++n}`, currentFinancialYear: () => '2026-27' }; });
jest.mock('../../src/lib/razorpayAdapter', () => ({
  createRazorpayOrder: jest.fn(async () => ({ id: `order_T${Math.random().toString(36).slice(2, 10)}`, amount: 0, currency: 'INR', status: 'created' })),
  razorpayGet: jest.fn(),
  razorpayCapture: jest.fn(async () => true),
  razorpayKeyId: () => 'rzp_test_key',
  verifyRazorpaySignature: jest.fn(() => true),
  isRazorpayEnabled: () => true,
}));

const DAY = 86400000;

describe('Storefront themes and online booking payment', () => {
  jest.setTimeout(120000);
  let db: MongoMemoryReplSet;
  const admin: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'SUPER_ADMIN' };
  const customerActor: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'CUSTOMER' };
  let customer: InstanceType<typeof CustomerModel>;
  let branch: InstanceType<typeof BranchModel>;
  let pest: InstanceType<typeof ServiceModel>;
  let repair: InstanceType<typeof ServiceModel>;
  let acType: InstanceType<typeof MasterModel>;
  const address = { line1: 'Test address', city: 'Delhi', state: 'Delhi', pinCode: '110001', country: 'India' };

  beforeAll(async () => {
    db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(db.getUri());
    await Promise.all([InvoiceModel.init(), PaymentReceiptModel.init(), ServiceRequestModel.init(), BookingCheckoutModel.init(), StorefrontThemeModel.init(), StorefrontConfigModel.init()]);
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });
  beforeEach(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
    (razorpay.razorpayGet as jest.Mock).mockReset();
    await UserModel.create([
      { _id: admin.sub, name: 'Admin', mobile: '9000000100', passwordHash: 'unused', role: 'SUPER_ADMIN' },
      { _id: customerActor.sub, name: 'Customer', mobile: '9000000001', passwordHash: 'unused', role: 'CUSTOMER' },
    ]);
    customer = await CustomerModel.create({ name: 'Customer', userId: customerActor.sub, contacts: [{ mobile: '9000000001', isPrimary: true }] });
    const [pestCategory, appliance, brand, ac] = await MasterModel.create([
      { masterType: 'SERVICE_CATEGORY', key: 'PEST_CONTROL', label: 'Pest Control' },
      { masterType: 'SERVICE_CATEGORY', key: 'HOME_APPLIANCES', label: 'Home Appliances' },
      { masterType: 'BRAND', key: 'LG', label: 'LG' },
      { masterType: 'PRODUCT_TYPE', key: 'AC', label: 'AC' },
    ]);
    acType = ac;
    branch = await BranchModel.create({ name: 'Branch', code: 'TEST', active: true, dailyCapacityPerSlot: 1, coverage: { pinCodes: ['110001'] }, serviceCategoryIds: [pestCategory._id, appliance._id], registeredAddress: { state: 'Delhi' } });
    pest = await ServiceModel.create({ name: 'Cockroach control', categoryId: pestCategory._id, active: true, pricing: { basePrice: 0, options: [{ key: '1bhk', label: '1 BHK', price: 899 }, { key: '2bhk', label: '2 BHK', price: 1199, mrp: 1499 }] } });
    repair = await ServiceModel.create({ name: 'AC repair', categoryId: appliance._id, active: true, applicableProductTypeIds: [ac._id], pricing: { basePrice: 0, inspectionCharge: 199 } });
    (brand as unknown as { _id: Types.ObjectId });
  });

  function paid(orderId: string, amount: number) {
    (razorpay.razorpayGet as jest.Mock).mockImplementation(async (path: string) => path.startsWith('payments/')
      ? { order_id: orderId, amount, currency: 'INR', status: 'captured', captured: true }
      : { items: [{ id: 'pay_Recovered1', status: 'captured' }] });
  }
  const booking = (extra: Record<string, unknown> = {}) => ({
    serviceId: pest.id, customerId: customer.id, addressSnapshot: address, source: 'CUSTOMER_APP', optionKey: '2bhk',
    bookingAttemptId: '6f1c2a4e-1d1a-4c55-9a3f-2b8d0c1e9f01', ...extra,
  });

  describe('themes', () => {
    it('serves the everyday theme and festivals scheduled for the coming weeks', async () => {
      const now = new Date();
      await createTheme({ key: 'normal', name: 'Normal', base: 'classic', isDefault: true });
      await createTheme({ key: 'christmas-26', name: 'Christmas', base: 'christmas', festive: true, effects: ['snow'], startsAt: new Date(now.getTime() + DAY), endsAt: new Date(now.getTime() + 5 * DAY) });
      await createTheme({ key: 'far-away', name: 'Far', base: 'holi', startsAt: new Date(now.getTime() + 200 * DAY), endsAt: new Date(now.getTime() + 201 * DAY) });
      await createTheme({ key: 'over', name: 'Over', base: 'diwali', startsAt: new Date(now.getTime() - 5 * DAY), endsAt: new Date(now.getTime() - DAY) });
      await createTheme({ key: 'off', name: 'Off', base: 'newyear', active: false, startsAt: new Date(now.getTime() - DAY), endsAt: new Date(now.getTime() + DAY) });
      const storefront = await getPublicStorefront(now);
      expect(storefront.defaultThemeId).toBe('normal');
      expect(storefront.autoFestivals).toBe(false);
      expect(storefront.festivals.map(theme => theme.id)).toEqual(['christmas-26']);
      expect(storefront.festivals[0]).toMatchObject({ base: 'christmas', effects: ['snow'], festive: true });
      expect(storefront.themes.map(theme => theme.id)).toEqual(['normal']);
    });
    it('keeps exactly one everyday theme that cannot be scheduled or switched off', async () => {
      const first = await createTheme({ key: 'normal', name: 'Normal', isDefault: true });
      const second = await createTheme({ key: 'calm', name: 'Calm', isDefault: true });
      expect(await StorefrontThemeModel.countDocuments({ isDefault: true })).toBe(1);
      expect((await StorefrontThemeModel.findById(first._id))!.isDefault).toBe(false);
      await expect(updateTheme(String(second._id), { active: false })).rejects.toThrow('cannot be switched off');
      await expect(updateTheme(String(second._id), { startsAt: new Date(), endsAt: new Date(Date.now() + DAY) })).rejects.toThrow('cannot have a schedule');
      await expect(createTheme({ key: 'calm', name: 'Duplicate' })).rejects.toThrow('already exists');
    });
    it('rejects stale layout saves and exposes the public storefront with caching', async () => {
      const app = createApp();
      const auth = 'Bearer ' + signAccessToken(admin);
      const config = await request(app).get('/api/v1/customer-app/storefront/config').set('Authorization', auth).expect(200);
      const version = config.body.data.version;
      await request(app).put('/api/v1/customer-app/storefront/config').set('Authorization', auth)
        .send({ version, searchHints: ['AC service'], checkout: { onlinePayment: true, payAfterService: false } }).expect(200);
      await request(app).put('/api/v1/customer-app/storefront/config').set('Authorization', auth)
        .send({ version, searchHints: ['Old'] }).expect(409);
      await request(app).put('/api/v1/customer-app/storefront/config').set('Authorization', auth)
        .send({ version: version + 1, tabs: [{ id: 'all', label: 'All', kind: 'all', hidden: true }] }).expect(422);
      await request(app).post('/api/v1/customer-app/storefront/themes').set('Authorization', auth)
        .send({ key: 'Bad Key', name: 'Bad' }).expect(422);
      const pub = await request(app).get('/api/v1/public/customer-app/storefront').expect(200);
      expect(pub.headers['cache-control']).toContain('max-age=60');
      expect(pub.body.data).toMatchObject({ searchHints: ['AC service'], checkout: { onlinePayment: true, payAfterService: false } });
      await expect(updateStorefrontConfig({ version: 99 })).rejects.toThrow('Reload');
    });
  });

  describe('paying online for a fixed-price booking', () => {
    it('creates the booking only after a verified payment, once, and settles its invoice', async () => {
      const checkout = await createBookingCheckout(booking({ expectedTotal: 1199 }), customerActor);
      expect(checkout).toMatchObject({ status: 'PENDING', amount: 119900, keyId: 'rzp_test_key' });
      const orderId = (checkout as { orderId: string }).orderId;
      expect(await ServiceRequestModel.countDocuments()).toBe(0);
      // The same attempt reuses its open order instead of charging twice.
      expect(await createBookingCheckout(booking(), customerActor)).toMatchObject({ orderId });

      paid(orderId, 119900);
      const signature = 'a'.repeat(64);
      const [first, second] = await Promise.all([
        confirmBookingCheckout({ orderId, paymentId: 'pay_Test1', signature }, customerActor),
        finalizeBookingCheckout(orderId, 'pay_Test1'),
      ]);
      expect(first.status).toBe('BOOKED');
      expect(second.status).toBe('BOOKED');
      expect(await ServiceRequestModel.countDocuments()).toBe(1);
      const sr = (await ServiceRequestModel.findOne())!;
      expect(sr).toMatchObject({ paymentMode: 'ONLINE', prepayment: { orderId, paymentId: 'pay_Test1', amount: 1199 } });
      expect(sr.bookingPrice).toMatchObject({ total: 1199, option: { key: '2bhk' } });
      expect(await createBookingCheckout(booking(), customerActor)).toMatchObject({ status: 'BOOKED', serviceRequestId: sr.id });

      const bill = await createDirectInvoice({ customerId: customer.id, branchId: branch.id, serviceRequestId: sr.id, items: [] }, admin);
      expect(bill).toMatchObject({ total: 1199, amountPaid: 1199, status: 'PAID' });
      expect(await PaymentReceiptModel.countDocuments({ invoiceId: bill._id, method: 'GATEWAY' })).toBe(1);
    });
    it('does not book an unverified or mismatched payment', async () => {
      const { orderId } = await createBookingCheckout(booking(), customerActor) as { orderId: string };
      (razorpay.razorpayGet as jest.Mock).mockResolvedValue({ order_id: orderId, amount: 119900, currency: 'INR', status: 'authorized', captured: false });
      expect(await finalizeBookingCheckout(orderId, 'pay_Test2')).toEqual({ status: 'PENDING' });
      (razorpay.razorpayGet as jest.Mock).mockResolvedValue({ order_id: orderId, amount: 100, currency: 'INR', status: 'captured', captured: true });
      await expect(finalizeBookingCheckout(orderId, 'pay_Test2')).rejects.toThrow('does not match');
      (razorpay.verifyRazorpaySignature as jest.Mock).mockReturnValueOnce(false);
      await expect(confirmBookingCheckout({ orderId, paymentId: 'pay_Test2', signature: 'b'.repeat(64) }, customerActor)).rejects.toThrow('signature');
      await expect(confirmBookingCheckout({ orderId, paymentId: 'pay_Test2', signature: 'b'.repeat(64) }, { ...customerActor, sub: new Types.ObjectId().toString() })).rejects.toThrow('not found');
      expect(await ServiceRequestModel.countDocuments()).toBe(0);
    });
    it('keeps captured money for review when the booking can no longer be made', async () => {
      const { orderId } = await createBookingCheckout(booking(), customerActor) as { orderId: string };
      pest.active = false; await pest.save();
      paid(orderId, 119900);
      expect(await finalizeBookingCheckout(orderId, 'pay_Test3')).toMatchObject({ status: 'REVIEW' });
      expect(await BookingCheckoutModel.findOne({ orderId })).toMatchObject({ status: 'REVIEW', paymentId: 'pay_Test3' });

      // The office sees who paid and why it failed, then retries or closes it.
      const app = createApp();
      const auth = 'Bearer ' + signAccessToken(admin);
      const reviews = await request(app).get('/api/v1/service-requests/checkout/reviews').set('Authorization', auth).expect(200);
      expect(reviews.body.data[0]).toMatchObject({ orderId, amount: 1199, serviceName: 'Cockroach control', customer: { name: 'Customer', mobile: '9000000001' } });
      pest.active = true; await pest.save();
      const retried = await request(app).post(`/api/v1/service-requests/checkout/${orderId}/retry`).set('Authorization', auth).send({}).expect(200);
      expect(retried.body.data).toMatchObject({ status: 'BOOKED' });
      expect(await ServiceRequestModel.findOne()).toMatchObject({ paymentMode: 'ONLINE', prepayment: { paymentId: 'pay_Test3' } });
      await request(app).post(`/api/v1/service-requests/checkout/${orderId}/retry`).set('Authorization', auth).send({}).expect(409);
    });
    it('captures a payment left on hold and returns the job number on later checks', async () => {
      const { orderId } = await createBookingCheckout(booking(), customerActor) as { orderId: string };
      let captured = false;
      (razorpay.razorpayCapture as jest.Mock).mockImplementationOnce(async () => { captured = true; return true; });
      (razorpay.razorpayGet as jest.Mock).mockImplementation(async () => ({ order_id: orderId, amount: 119900, currency: 'INR', status: captured ? 'captured' : 'authorized', captured }));
      const result = await finalizeBookingCheckout(orderId, 'pay_Hold1');
      expect(razorpay.razorpayCapture).toHaveBeenCalledWith('pay_Hold1', 119900);
      expect(result).toMatchObject({ status: 'BOOKED' });
      const app = createApp();
      const status = await request(app).get(`/api/v1/service-requests/checkout/${orderId}`).set('Authorization', 'Bearer ' + signAccessToken(customerActor)).expect(200);
      expect(status.body.data).toMatchObject({ status: 'BOOKED', number: (result as { number: string }).number });
    });
    it('never reports an extra payment for an already booked visit as a normal booking', async () => {
      // Booked to pay after service, then an old online order for the same attempt gets paid.
      const { orderId } = await createBookingCheckout(booking(), customerActor) as { orderId: string };
      const job = await createServiceRequest(booking(), customerActor);
      expect(job.paymentMode).toBe('AFTER_SERVICE');
      paid(orderId, 119900);
      expect(await finalizeBookingCheckout(orderId, 'pay_Extra1')).toMatchObject({ status: 'REVIEW' });
      const checkout = (await BookingCheckoutModel.findOne({ orderId }))!;
      expect(checkout.status).toBe('REVIEW');
      expect(checkout.lastError).toContain(`booking ${job.number} is set to pay after service`);
      expect(await ServiceRequestModel.countDocuments()).toBe(1);
    });
    it('lets the office close a paid booking it handled by hand', async () => {
      const { orderId } = await createBookingCheckout(booking(), customerActor) as { orderId: string };
      pest.active = false; await pest.save();
      paid(orderId, 119900);
      await finalizeBookingCheckout(orderId, 'pay_Test4');
      const app = createApp();
      const auth = 'Bearer ' + signAccessToken(admin);
      await request(app).post(`/api/v1/service-requests/checkout/${orderId}/resolve`).set('Authorization', auth).send({ outcome: 'REFUNDED', note: '' }).expect(422);
      const closed = await request(app).post(`/api/v1/service-requests/checkout/${orderId}/resolve`).set('Authorization', auth)
        .send({ outcome: 'REFUNDED', note: 'Refunded in Razorpay dashboard' }).expect(200);
      expect(closed.body.data).toMatchObject({ status: 'RESOLVED', resolution: { outcome: 'REFUNDED', by: admin.sub } });
      const reviews = await request(app).get('/api/v1/service-requests/checkout/reviews').set('Authorization', auth).expect(200);
      expect(reviews.body.data).toHaveLength(0);
      // The customer's app keeps showing "payment received", never "pay again".
      const status = await request(app).get(`/api/v1/service-requests/checkout/${orderId}`).set('Authorization', 'Bearer ' + signAccessToken(customerActor)).expect(200);
      expect(status.body.data).toMatchObject({ status: 'REVIEW' });
    });
    it('offers online payment only for fixed prices and can require it', async () => {
      await expect(createBookingCheckout(booking({ serviceId: repair.id, optionKey: undefined }), customerActor)).rejects.toThrow('paid after the visit');
      const config = await StorefrontConfigModel.create({ key: 'default' });
      await updateStorefrontConfig({ version: config.version, checkout: { onlinePayment: true, payAfterService: false } });
      await expect(createServiceRequest(booking(), customerActor)).rejects.toThrow('pay online');
      // Appliance repairs are still booked to pay after the visit.
      await expect(createServiceRequest(booking({ serviceId: repair.id, optionKey: undefined, bookingAttemptId: undefined }), customerActor)).resolves.toMatchObject({ paymentMode: 'AFTER_SERVICE' });
    });
  });

  it('books several appliances in one visit at one service charge each', async () => {
    const brand = await MasterModel.findOne({ masterType: 'BRAND' });
    const [a, b] = await CustomerProductModel.create([
      { customerId: customer._id, brandId: brand!._id, productTypeId: acType._id },
      { customerId: customer._id, brandId: brand!._id, productTypeId: acType._id },
    ]);
    const other = await CustomerProductModel.create({ customerId: new Types.ObjectId(), brandId: brand!._id, productTypeId: acType._id });
    const base = { serviceId: repair.id, customerId: customer.id, addressSnapshot: address, source: 'CUSTOMER_APP' };
    await expect(createServiceRequest({ ...base, customerProductIds: [a.id, other.id] }, customerActor)).rejects.toThrow('appliance not found');
    await expect(createServiceRequest({ ...base, customerProductIds: [a.id, b.id], expectedTotal: 199 }, customerActor)).rejects.toThrow('price changed');
    const sr = await createServiceRequest({ ...base, customerProductIds: [a.id, b.id], expectedTotal: 398 }, customerActor);
    expect(sr.bookingPrice).toMatchObject({ mode: 'ESTIMATE', quantity: 2, total: 398, visitingCharge: 0 });
    expect(sr.customerProductIds?.map(String)).toEqual([a.id, b.id]);
    expect(String(sr.customerProductId)).toBe(a.id);
  });
});
