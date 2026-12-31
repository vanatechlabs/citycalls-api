import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { UserModel } from '../../src/modules/users/users.model';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MasterModel } from '../../src/modules/config/master.model';
import { ServiceModel } from '../../src/modules/catalog/catalog.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { BranchModel, TeamModel } from '../../src/modules/organization/organization.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { ServiceVisitModel } from '../../src/modules/field-execution/serviceVisits.model';
import { InvoiceModel } from '../../src/modules/finance/invoices.model';
import { ProformaInvoiceModel } from '../../src/modules/finance/proformaInvoices.model';
import { PaymentReceiptModel } from '../../src/modules/finance/paymentReceipts.model';
import { OtpModel } from '../../src/modules/auth/otp.model';
import { quoteService } from '../../src/modules/catalog/servicePricing';
import { bulkChangeCategory, createService, updateService } from '../../src/modules/catalog/catalog.service';
import { assignServiceRequest, createServiceRequest, updateStatus, verifyCompletionOtp } from '../../src/modules/service-requests/serviceRequests.service';
import { completeVisit, processSyncBatch } from '../../src/modules/field-execution/serviceVisits.service';
import { getProformaInvoice, acceptProformaInvoice, listProformaInvoices } from '../../src/modules/finance/proformaInvoices.service';
import { recordPayment } from '../../src/modules/finance/payments.service';
import { createDirectInvoice } from '../../src/modules/finance/invoices.service';
import { getEstimate, createEstimate, shareEstimate, respondToEstimate, approveEstimateOnSite } from '../../src/modules/finance/estimates.service';
import { FileModel } from '../../src/modules/files/files.model';
import { EstimateModel } from '../../src/modules/finance/estimates.model';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import { assertSlotAvailable, getAppointmentSlots } from '../../src/modules/appointment-slots/appointmentSlots.service';
import { indiaDay, indiaDayRange } from '../../src/lib/indiaDate';
import { VendorModel, VendorTechnicianModel } from '../../src/modules/vendors/vendors.model';
import { VendorInvoiceModel, VendorPayoutModel } from '../../src/modules/vendors/vendorFinance.model';
import { createVendorPayout, approveVendorInvoice, markPayoutPaid } from '../../src/modules/vendors/vendorFinance.service';
import { convertEstimateToProforma } from '../../src/modules/finance/proformaInvoices.service';
import { convertProformaToInvoice } from '../../src/modules/finance/invoices.service';
import { trigger } from '../../src/lib/notifications';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/realtime', () => ({ emitServiceRequestStatusChanged: jest.fn(), emitServiceRequestAssigned: jest.fn(), emitGateAccessChanged: jest.fn(), emitTechnicianLocationUpdated: jest.fn(), emitNotificationNew: jest.fn() }));
jest.mock('../../src/lib/pdfGenerator', () => ({ generateDocumentPdf: jest.fn(async () => '/receipt.pdf') }));
jest.mock('../../src/lib/permissionCache', () => ({ getDataScope: (role: string) => role === 'SUPER_ADMIN' ? 'ALL' : 'OWN' }));
jest.mock('../../src/lib/statusEngine', () => ({ assertValidTransition: jest.fn(), getAllowedTransitions: () => [] }));
jest.mock('../../src/lib/numbering', () => { let n = 0; return { getNextNumber: async () => `TEST-${++n}`, currentFinancialYear: () => '2026-27' }; });

describe('App pricing and safety contracts against transactional MongoDB', () => {
  jest.setTimeout(120000);
  let db: MongoMemoryReplSet;
  const admin: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'SUPER_ADMIN' };
  const customerActor: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'CUSTOMER' };
  let customer: InstanceType<typeof CustomerModel>;
  let branch: InstanceType<typeof BranchModel>;
  let fixed: InstanceType<typeof ServiceModel>;
  let hourly: InstanceType<typeof ServiceModel>;
  let repair: InstanceType<typeof ServiceModel>;
  const address = { line1: 'Test address', city: 'Delhi', state: 'Delhi', pinCode: '110001', country: 'India' };

  beforeAll(async () => {
    db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(db.getUri());
    await Promise.all([InvoiceModel.init(), PaymentReceiptModel.init(), ServiceRequestModel.init(), ProformaInvoiceModel.init(), VendorInvoiceModel.init(), VendorPayoutModel.init()]);
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });
  beforeEach(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
    // The auth middleware loads the signed-in user from the database.
    await UserModel.create([
      { _id: admin.sub, name: 'Admin', mobile: '9000000100', passwordHash: 'unused', role: 'SUPER_ADMIN' },
      { _id: customerActor.sub, name: 'Customer', mobile: '9000000001', passwordHash: 'unused', role: 'CUSTOMER' },
    ]);
    customer = await CustomerModel.create({ name: 'Customer', userId: customerActor.sub, contacts: [{ mobile: '9000000001', isPrimary: true }] });
    const [normal, help, appliance] = await MasterModel.create([
      { masterType: 'SERVICE_CATEGORY', key: 'BEAUTY_SALOON', label: 'Salon' },
      { masterType: 'SERVICE_CATEGORY', key: 'HELP_NOW', label: 'Help Now' },
      { masterType: 'SERVICE_CATEGORY', key: 'HOME_APPLIANCES', label: 'Home Appliances' },
    ]);
    branch = await BranchModel.create({ name: 'Branch', code: 'TEST', active: true, dailyCapacityPerSlot: 1, coverage: { pinCodes: ['110001'] }, serviceCategoryIds: [normal._id, help._id, appliance._id], registeredAddress: { state: 'Delhi' } });
    fixed = await ServiceModel.create({ name: 'Fixed service', categoryId: normal._id, active: true, pricing: { basePrice: 250, mode: 'HOURLY' } });
    hourly = await ServiceModel.create({ name: 'Hourly help', categoryId: help._id, active: true, pricing: { basePrice: 150, hourlyRate: 200, mode: 'HOURLY' } });
    repair = await ServiceModel.create({ name: 'Repair', categoryId: appliance._id, active: true, pricing: { basePrice: 999, visitingCharge: 50, inspectionCharge: 100 } });
  });
  async function job(service = fixed, extra: Record<string, unknown> = {}) {
    return ServiceRequestModel.create({ number: new Types.ObjectId().toString(), customerId: customer._id, branchId: branch._id, serviceId: service._id, addressSnapshot: address, source: 'CUSTOMER_APP', createdBy: admin.sub, status: 'WORK_IN_PROGRESS', bookingPrice: await quoteService(service), ...extra });
  }
  async function invoice(serviceRequestId?: Types.ObjectId) {
    return InvoiceModel.create({ number: new Types.ObjectId().toString(), customerId: customer._id, branchId: branch._id, serviceRequestId, financialYear: '2026-27', items: [{ description: 'Service', qty: 1, unitPrice: 250, lineTotal: 250 }], subtotal: 250, total: 250, status: 'ISSUED' });
  }

  it('forces non-HelpNow services to fixed pricing', async () => {
    expect(await quoteService(fixed, { hours: 4, helpers: 3 })).toMatchObject({ mode: 'FIXED', total: 250, hours: 1, helpers: 1 });
  });
  it('calculates booked hours per helper and supports fixed HelpNow', async () => {
    expect(await quoteService(hourly, { hours: 3, helpers: 2 })).toMatchObject({ mode: 'HOURLY', total: 1200 });
    hourly.pricing.mode = 'FIXED';
    expect(await quoteService(hourly, { hours: 3, helpers: 2 })).toMatchObject({ mode: 'FIXED', total: 150 });
  });
  it('quotes a per-appliance service charge and never a visiting charge', async () => {
    expect(await quoteService(repair)).toMatchObject({ mode: 'ESTIMATE', total: 100, visitingCharge: 0, prepayable: false });
    expect(await quoteService(repair, { quantity: 3 })).toMatchObject({ quantity: 3, total: 300 });
    await expect(quoteService(repair, { quantity: 11 })).rejects.toThrow('between 1 and');
    expect((await quoteService(fixed)).items.map(item => item.description)).not.toContain('Visiting charge');
  });
  it('charges the admin-set price of the chosen BHK option', async () => {
    fixed.pricing.options = [{ key: '1bhk', label: '1 BHK', price: 899 }, { key: '2bhk', label: '2 BHK', price: 1199, mrp: 1499 }];
    await expect(quoteService(fixed)).rejects.toThrow('Choose an option');
    await expect(quoteService(fixed, { optionKey: '4bhk' })).rejects.toThrow('no longer available');
    expect(await quoteService(fixed, { optionKey: '2BHK' })).toMatchObject({ mode: 'FIXED', total: 1199, prepayable: true, option: { key: '2bhk', label: '2 BHK' } });
  });
  it('keeps a sub-category inside its own category', async () => {
    const salon = await MasterModel.findOne({ key: 'BEAUTY_SALOON' });
    const help = await MasterModel.findOne({ key: 'HELP_NOW' });
    const facials = await MasterModel.create({ masterType: 'SERVICE_CATEGORY', key: 'BEAUTY_SALOON__FACIALS', label: 'Facials', parentId: salon!._id });
    const created = await createService({ name: 'Gold Facial', categoryId: salon!._id, subCategoryId: facials._id, active: true, pricing: { basePrice: 999 } });
    expect(String(created.subCategoryId)).toBe(facials.id);
    await expect(createService({ name: 'Cooking help', categoryId: help!._id, subCategoryId: facials._id, active: true, pricing: { basePrice: 199 } }))
      .rejects.toMatchObject({ statusCode: 422 });
    // Moving the service drops a sub-category that no longer fits; null clears it.
    const moved = await updateService(created.id, { categoryId: help!._id });
    expect(moved.subCategoryId).toBeUndefined();
    await updateService(created.id, { categoryId: salon!._id, subCategoryId: facials._id });
    expect((await updateService(created.id, { subCategoryId: null })).subCategoryId ?? null).toBeNull();
    await updateService(created.id, { subCategoryId: facials._id });
    expect(await bulkChangeCategory([created.id, fixed.id], salon!.id)).toEqual({ matched: 2, modified: 0 });
    expect(await bulkChangeCategory([created.id], help!.id)).toEqual({ matched: 1, modified: 1 });
    expect((await ServiceModel.findById(created.id))!.subCategoryId).toBeUndefined();
  });
  it('rejects out-of-range hourly plans and unpublished prices', async () => {
    await expect(quoteService(hourly, { hours: 17 })).rejects.toThrow();
    fixed.pricing.basePrice = 0;
    await expect(quoteService(fixed)).rejects.toThrow('needs a price');
  });
  it('rejects inactive services and stale displayed prices on booking', async () => {
    await expect(createServiceRequest({ serviceId: fixed.id, customerId: customer.id, addressSnapshot: address, source: 'CUSTOMER_APP', expectedTotal: 1 }, customerActor)).rejects.toThrow('price changed');
    fixed.active = false; await fixed.save();
    await expect(createServiceRequest({ serviceId: fixed.id, customerId: customer.id, addressSnapshot: address, source: 'CUSTOMER_APP' }, customerActor)).rejects.toThrow('Active service');
  });
  it('persists a price that survives subsequent catalog edits', async () => {
    const sr = await createServiceRequest({ serviceId: fixed.id, customerId: customer.id, addressSnapshot: address, source: 'CUSTOMER_APP', expectedTotal: 250 }, customerActor);
    fixed.pricing.basePrice = 999; await fixed.save();
    const bill = await createDirectInvoice({ customerId: customer.id, branchId: branch.id, serviceRequestId: sr.id, items: [{ description: 'Tampered', qty: 1, unitPrice: 1 }] }, admin);
    expect(bill.total).toBe(250);
  });
  it('returns one booking for concurrent retries of the same attempt', async () => {
    await MasterModel.create({ masterType: 'APPOINTMENT_SLOT', key: 'MORNING', label: 'Morning', active: true });
    const data = {
      serviceId: fixed.id, customerId: customer.id, addressSnapshot: address, source: 'CUSTOMER_APP',
      scheduledDate: new Date(Date.now() + 3 * 86400000), scheduledSlot: 'Morning',
      bookingAttemptId: '2ca115d7-98d2-4ff8-8c74-1069a971ba2e',
    };
    const bookings = await Promise.all([
      createServiceRequest(data, customerActor),
      createServiceRequest(data, customerActor),
    ]);
    expect(bookings[0].id).toBe(bookings[1].id);
    expect(await ServiceRequestModel.countDocuments()).toBe(1);
  });
  it('offers every configured slot of an open day, also outside office hours, and none on a closed one', async () => {
    const date = new Date(Date.now() + 3 * 86400000);
    const day = new Date(indiaDay(date) + 'T12:00:00Z').getUTCDay();
    branch.workingHours = [{ day, openTime: '10:00', closeTime: '18:00', closed: false }];
    await branch.save();
    await MasterModel.create([
      { masterType: 'APPOINTMENT_SLOT', key: 'EARLY', label: 'Early', meta: { startTime: '08:00', endTime: '10:00' } },
      { masterType: 'APPOINTMENT_SLOT', key: 'OPEN', label: 'Open', meta: { startTime: '10:00', endTime: '12:00' } },
    ]);
    const past = await getAppointmentSlots(branch.id, new Date(Date.now() - 7 * 86400000));
    expect(past).toEqual({ dayClosed: true, slots: [] });
    const { slots } = await getAppointmentSlots(branch.id, date);
    // Free places used to be reported as unavailable here, which phones print as "Full".
    expect(slots.map(slot => [slot.key, slot.available, slot.remaining])).toEqual([['EARLY', true, 1], ['OPEN', true, 1]]);
    await expect(assertSlotAvailable(branch.id, date, 'Early')).resolves.toBeUndefined();
    await expect(assertSlotAvailable(branch.id, date, 'Open')).resolves.toBeUndefined();

    const nextDay = new Date(date.getTime() + 86400000);
    expect(await getAppointmentSlots(branch.id, nextDay)).toEqual({ dayClosed: true, slots: [] });
    await expect(assertSlotAvailable(branch.id, nextDay, 'Open')).rejects.toThrow('closed on the selected date');
  });
  it('cuts booking slots from the branch hours when a slot length is set, or when no master slot fits', async () => {
    const date = new Date(Date.now() + 3 * 86400000);
    const day = new Date(indiaDay(date) + 'T12:00:00Z').getUTCDay();
    branch.workingHours = [{ day, openTime: '10:00', closeTime: '17:00', closed: false }];
    await branch.save();
    // A plain "Morning" with no times can't be matched to the hours.
    await MasterModel.create({ masterType: 'APPOINTMENT_SLOT', key: 'MORNING', label: 'Morning', active: true });
    let { slots } = await getAppointmentSlots(branch.id, date);
    expect(slots.map(slot => slot.label)).toEqual(['10:00 AM – 12:00 PM', '12:00 PM – 2:00 PM', '2:00 PM – 4:00 PM', '4:00 PM – 5:00 PM']);
    expect(slots.every(slot => slot.available)).toBe(true);

    branch.slotMinutes = 180;
    await branch.save();
    ({ slots } = await getAppointmentSlots(branch.id, date));
    expect(slots.map(slot => slot.label)).toEqual(['10:00 AM – 1:00 PM', '1:00 PM – 4:00 PM', '4:00 PM – 5:00 PM']);
    await expect(assertSlotAvailable(branch.id, date, '1:00 PM – 4:00 PM')).resolves.toBeUndefined();
    await expect(assertSlotAvailable(branch.id, date, 'Morning')).rejects.toThrow('available appointment slot');
  });

  it('prevents concurrent bookings from taking the last slot twice', async () => {
    await MasterModel.create({ masterType: 'APPOINTMENT_SLOT', key: 'MORNING', label: 'Morning', active: true });
    const date = new Date(Date.now() + 3 * 86400000);
    const data = { serviceId: fixed.id, customerId: customer.id, addressSnapshot: address, source: 'CUSTOMER_APP', scheduledDate: date, scheduledSlot: 'Morning' };
    const results = await Promise.allSettled([createServiceRequest(data, customerActor), createServiceRequest(data, customerActor)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await ServiceRequestModel.countDocuments()).toBe(1);
  });
  it('shares a Mygate invite with the allocated technician, and clears it on dispatch', async () => {
    // Only a company approved for the kind of work (HIGLOW: salon) that serves the area can be sent.
    const suitable = { commissionModel: 'FIXED', partnerProfile: { businessCategories: ['HIGLOW'] }, serviceAreas: { pinCodes: [address.pinCode] } };
    const vendor = await VendorModel.create({ companyName: 'Vendor', ...suitable });
    const technician = await UserModel.create({
      name: 'Allocated technician', mobile: '9000000015', passwordHash: 'unused',
      role: 'VENDOR_TECHNICIAN', vendorId: vendor._id,
    });
    const techActor: AccessTokenPayload = { sub: technician.id, role: 'VENDOR_TECHNICIAN', vendorId: vendor.id };
    await VendorTechnicianModel.create({ userId: technician._id, vendorId: vendor._id });
    // A real technician of the same vendor who is not on this job.
    const otherTechnician = await UserModel.create({
      name: 'Other technician', mobile: '9000000016', passwordHash: 'unused',
      role: 'VENDOR_TECHNICIAN', vendorId: vendor._id,
    });
    const otherTechActor: AccessTokenPayload = { sub: otherTechnician.id, role: 'VENDOR_TECHNICIAN', vendorId: vendor.id };
    const app = createApp();
    const base = '/api/v1/service-requests';
    const auth = (actor: AccessTokenPayload) => 'Bearer ' + signAccessToken(actor);
    const date = new Date();
    await MasterModel.create({ masterType: 'APPOINTMENT_SLOT', key: 'MORNING', label: 'Morning', active: true });
    const quote = await request(app).post(base + '/quote').set('Authorization', auth(customerActor))
      .send({ serviceId: fixed.id, addressSnapshot: address }).expect(200);
    const booking = await request(app).post(base).set('Authorization', auth(customerActor)).send({
      customerId: customer.id, serviceId: fixed.id, source: 'CUSTOMER_APP', addressSnapshot: address,
      expectedTotal: quote.body.data.total, scheduledDate: date, scheduledSlot: 'Morning',
    }).expect(201);
    const sr = { id: String(booking.body.data._id) };
    const jobPath = base + '/' + sr.id;
    const team = await TeamModel.create({ name: 'Dispatch team', branchId: branch.id });
    await request(app).post(jobPath + '/dispatch').set('Authorization', auth(admin))
      .send({ assigneeType: 'TEAM', assigneeId: team.id, branchId: branch.id }).expect(200)
      .expect(response => expect(response.body.data.status).toBe('ASSIGNED_TO_TEAM'));
    await request(app).post(jobPath + '/dispatch').set('Authorization', auth(admin))
      .send({ assigneeType: 'VENDOR', assigneeId: vendor.id, branchId: branch.id }).expect(200);
    await request(app).patch(jobPath + '/vendor-technician').set('Authorization', auth(admin))
      .send({ technicianUserId: technician.id }).expect(200);
    await request(app).get(jobPath).set('Authorization', auth(techActor)).expect(200);
    const path = jobPath + '/gate-access';
    const gate = await request(app).get(path).set('Authorization', auth(customerActor)).expect(200);
    const invite = { visitVersion: gate.body.data.visitVersion, society: 'Test Society', tower: 'A', flat: '104', inviteCode: '456789' };
    await request(app).put(path).set('Authorization', auth(customerActor)).send(invite).expect(200);
    await request(app).get(path).set('Authorization', auth(techActor)).expect(200)
      .expect(response => expect(response.body.data.inviteCode).toBe(invite.inviteCode));
    await request(app).get(path).set('Authorization', auth(admin)).expect(200)
      .expect(response => expect(response.body.data.inviteCode).toBeUndefined());
    await request(app).get(path).set('Authorization', auth(otherTechActor)).expect(404);
    await request(app).patch(path).set('Authorization', auth(techActor)).send({ arrival: 'BLOCKED' }).expect(200);
    await request(app).put(path).set('Authorization', auth(customerActor)).send(invite).expect(409);
    await request(app).get(path).set('Authorization', auth(customerActor)).expect(200)
      .expect(response => expect(response.body.data.arrival).toBe('BLOCKED'));
    expect(trigger).toHaveBeenCalledWith('GATE_ENTRY_BLOCKED', expect.anything());
    (trigger as jest.Mock).mockClear();
    await request(app).patch(path).set('Authorization', auth(techActor)).send({ arrival: 'AT_GATE' }).expect(200);
    expect(trigger).toHaveBeenCalledWith('GATE_TECHNICIAN_AT_GATE', expect.objectContaining({
      variables: expect.not.objectContaining({ inviteCode: expect.anything() }),
    }));
    // A changed visit slot makes the old invite and arrival report stale.
    await ServiceRequestModel.updateOne({ _id: sr.id }, { $set: { scheduledSlot: 'Evening' } });
    await request(app).get(path).set('Authorization', auth(techActor)).expect(200)
      .expect(response => {
        expect(response.body.data.eligible).toBe(true);
        expect(response.body.data.status).toBe('NO_INVITE');
        expect(response.body.data.arrival).toBeUndefined();
        expect(response.body.data.inviteCode).toBeUndefined();
      });
    await ServiceRequestModel.updateOne({ _id: sr.id }, { $set: { scheduledSlot: 'Morning' } });
    // Live location: only the assigned technician, only while en route.
    const ping = { lat: 28.6, lng: 77.2 };
    await request(app).post(jobPath + '/location-ping').set('Authorization', auth(otherTechActor)).send(ping).expect(404);
    await request(app).post(jobPath + '/location-ping').set('Authorization', auth(techActor)).send(ping).expect(409);
    await request(app).post(jobPath + '/location-ping').set('Authorization', auth(customerActor)).send(ping).expect(403);
    // Nearby alert: one notification per visit when inside 500 m of the pin.
    await ServiceRequestModel.updateOne({ _id: sr.id }, { $set: { status: 'TECHNICIAN_EN_ROUTE', 'addressSnapshot.geo': { lat: 28.6, lng: 77.2 } } });
    (trigger as jest.Mock).mockClear();
    await request(app).post(jobPath + '/location-ping').set('Authorization', auth(techActor)).send({ lat: 28.65, lng: 77.2 }).expect(200)
      .expect(response => expect(response.body.data).toMatchObject({ nearbyAlertSent: false }));
    expect(trigger).not.toHaveBeenCalledWith('TECHNICIAN_NEARBY', expect.anything());
    await request(app).post(jobPath + '/location-ping').set('Authorization', auth(techActor)).send({ lat: 28.6018, lng: 77.2 }).expect(200)
      .expect(response => expect(response.body.data.nearbyAlertSent).toBe(true));
    await request(app).post(jobPath + '/location-ping').set('Authorization', auth(techActor)).send({ lat: 28.6005, lng: 77.2 }).expect(200)
      .expect(response => expect(response.body.data.nearbyAlertSent).toBe(false));
    expect((trigger as jest.Mock).mock.calls.filter(([key]) => key === 'TECHNICIAN_NEARBY')).toHaveLength(1);
    await ServiceRequestModel.updateOne({ _id: sr.id }, { $set: { status: 'ASSIGNED_TO_VENDOR' } });
    // Technician substitution clears the invite and tells the resident.
    const fresh = await request(app).get(path).set('Authorization', auth(customerActor)).expect(200);
    await request(app).put(path).set('Authorization', auth(customerActor))
      .send({ ...invite, visitVersion: fresh.body.data.visitVersion }).expect(200);
    (trigger as jest.Mock).mockClear();
    await request(app).patch(jobPath + '/vendor-technician').set('Authorization', auth(admin))
      .send({ technicianUserId: null }).expect(200);
    expect(trigger).toHaveBeenCalledWith('GATE_INVITE_CLEARED', expect.anything());
    expect((await ServiceRequestModel.findById(sr.id).select('+gateAccess +gateArrival'))?.gateAccess).toBeUndefined();
    await request(app).patch(jobPath + '/vendor-technician').set('Authorization', auth(admin))
      .send({ technicianUserId: technician.id }).expect(200);

    await expect(assignServiceRequest(sr.id, {
      assigneeType: 'VENDOR', assigneeId: new Types.ObjectId().toString(), method: 'MANUAL',
    }, admin, { branchId: branch.id })).rejects.toThrow('active vendor');
    expect((await ServiceRequestModel.findById(sr.id))?.status).toBe('ASSIGNED_TO_VENDOR');
    const replacement = await VendorModel.create({ companyName: 'Replacement', ...suitable });
    await assignServiceRequest(sr.id, {
      assigneeType: 'VENDOR', assigneeId: replacement.id, method: 'MANUAL',
    }, admin, { branchId: branch.id });
    expect(await ServiceRequestModel.findById(sr.id).select('+gateAccess')).toMatchObject({
      status: 'ASSIGNED_TO_VENDOR', assigneeId: replacement._id,
    });
    expect((await ServiceRequestModel.findById(sr.id).select('+gateAccess'))?.gateAccess).toBeUndefined();
    await request(app).get(path).set('Authorization', auth(techActor)).expect(404);
    await request(app).post(jobPath + '/cancel').set('Authorization', auth(customerActor))
      .send({ reason: 'Appointment no longer needed' }).expect(200);
    await request(app).get(jobPath).set('Authorization', auth(customerActor)).expect(200)
      .expect(response => expect(response.body.data.status).toBe('CANCELLED'));
  });

  it('blocks customer self-recorded collections before touching any invoice', async () => {
    await expect(recordPayment(new Types.ObjectId().toString(), { idempotencyKey: 'customer-forgery', amount: 250, method: 'CASH' }, customerActor)).rejects.toThrow('Customers cannot');
  });
  it('records duplicate payment retries once and rejects overpayment', async () => {
    const bill = await invoice();
    const input = { idempotencyKey: 'collection-attempt-1', amount: 100, method: 'CASH' as const };
    const first = await recordPayment(bill.id, input, admin);
    const second = await recordPayment(bill.id, input, admin);
    expect(second.id).toBe(first.id);
    expect((await InvoiceModel.findById(bill.id))!.amountPaid).toBe(100);
    expect(await PaymentReceiptModel.countDocuments()).toBe(1);
    await expect(recordPayment(bill.id, { ...input, idempotencyKey: 'overpayment-2', amount: 151 }, admin)).rejects.toThrow('outstanding');
  });
  it('keeps simultaneous partial collections consistent with their receipts', async () => {
    const bill = await invoice();
    await Promise.all([recordPayment(bill.id, { idempotencyKey: 'concurrent-a', amount: 100, method: 'CASH' }, admin), recordPayment(bill.id, { idempotencyKey: 'concurrent-b', amount: 150, method: 'CASH' }, admin)]);
    expect((await InvoiceModel.findById(bill.id))!).toMatchObject({ amountPaid: 250, status: 'PAID' });
    expect(await PaymentReceiptModel.countDocuments()).toBe(2);
  });
  it('denies another customer proforma detail, acceptance and listing', async () => {
    const other = await ProformaInvoiceModel.create({ number: 'OTHER', customerId: new Types.ObjectId(), branchId: branch._id, financialYear: '2026-27', items: [], subtotal: 10, total: 10, status: 'SHARED' });
    await expect(getProformaInvoice(other.id, customerActor)).rejects.toThrow('not found');
    await expect(acceptProformaInvoice(other.id, customerActor)).rejects.toThrow('not found');
    expect((await listProformaInvoices({ page: 1, limit: 20 }, 'OWN', customerActor)).items).toHaveLength(0);
  });
  it('denies a technician another technician’s financial document', async () => {
    const sr = await job();
    const estimate = await EstimateModel.create({ number: 'EST', customerId: customer._id, branchId: branch._id, serviceRequestId: sr._id, financialYear: '2026-27', items: [], subtotal: 1, total: 1 });
    await expect(getEstimate(estimate.id, { ...admin, role: 'TECHNICIAN', employeeId: new Types.ObjectId().toString() })).rejects.toThrow('not found');
  });
  it('rejects forged completion OTP and app-only confirmation', async () => {
    const sr = await job();
    await expect(completeVisit(sr.id, admin.sub, { type: 'OTP', value: '123456' })).rejects.toThrow('Verify');
    await expect(completeVisit(sr.id, admin.sub, { type: 'APP_CONFIRMATION' })).rejects.toThrow('OTP or signature');
    await expect(updateStatus(sr.id, 'SERVICE_COMPLETED', admin)).rejects.toThrow('completion proof');
  });
  it('does not use a login OTP as a completion OTP', async () => {
    const sr = await job();
    await OtpModel.create({ mobile: '9000000001', purpose: 'LOGIN', otpHash: 'unused', expiresAt: new Date(Date.now() + 60000) });
    await expect(verifyCompletionOtp(sr.id, '123456')).rejects.toThrow('expired or not found');
  });
  it('keeps a rejected offline action rejected after response loss and replay', async () => {
    const sr = await job();
    const action = { idempotencyKey: 'bad-offline-1', clientTimestamp: new Date(), actionType: 'UPDATE_WORK', payload: { labourCharge: -100 } };
    expect((await processSyncBatch(sr.id, [action], admin))[0].status).toBe('REJECTED');
    expect((await processSyncBatch(sr.id, [action], admin))[0].status).toBe('REJECTED');
    expect(await ServiceVisitModel.countDocuments()).toBe(0);
  });
  it('uses India day boundaries across UTC midnight', () => {
    expect(indiaDayRange(new Date('2026-11-12T20:00:00Z')).start.toISOString()).toBe('2026-11-12T18:30:00.000Z');
  });
  it('applies concurrent offline retries only once', async () => {
    const sr = await job(repair);
    const seal = await MasterModel.create({ masterType: 'PART', key: 'SEAL', label: 'Seal' });
    const action = { idempotencyKey: 'parts-retry-1', clientTimestamp: new Date(), actionType: 'ADD_PARTS', payload: { parts: [{ partId: seal.id, qty: 1 }] } };
    await Promise.all([processSyncBatch(sr.id, [action], admin), processSyncBatch(sr.id, [action], admin)]);
    expect((await ServiceVisitModel.findOne({ serviceRequestId: sr._id }))!.parts).toHaveLength(1);
    expect(await ServiceVisitModel.countDocuments()).toBe(1);
  });
  it('prices field parts from the parts list, ₹1 until the office sets a price', async () => {
    const sr = await job(repair);
    const seal = await MasterModel.create({ masterType: 'PART', key: 'SEAL', label: 'Seal' });
    const pcb = await MasterModel.create({ masterType: 'PART', key: 'PCB', label: 'PCB Board', meta: { price: 1850 } });
    const action = { idempotencyKey: 'parts-priced-1', clientTimestamp: new Date(), actionType: 'ADD_PARTS', payload: { parts: [{ partId: seal.id, name: 'Free text', qty: 2, unitPrice: 999 }, { partId: pcb.id, qty: 1, unitPrice: 1 }] } };
    expect((await processSyncBatch(sr.id, [action], admin))[0].status).toBe('APPLIED');
    const parts = (await ServiceVisitModel.findOne({ serviceRequestId: sr._id }))!.parts;
    expect(parts.map(p => [p.name, p.qty, p.unitPrice])).toEqual([['Seal', 2, 1], ['PCB Board', 1, 1850]]);
  });
  it('refuses parts typed outside the list and parts on fixed-price bookings', async () => {
    const repairJob = await job(repair);
    const typed = { idempotencyKey: 'parts-typed-1', clientTimestamp: new Date(), actionType: 'ADD_PARTS', payload: { parts: [{ name: 'Seal', qty: 1, unitPrice: 10 }] } };
    expect((await processSyncBatch(repairJob.id, [typed], admin))[0].status).toBe('REJECTED');
    const fixedJob = await job();
    const seal = await MasterModel.create({ masterType: 'PART', key: 'SEAL', label: 'Seal' });
    const onFixed = { idempotencyKey: 'parts-fixed-1', clientTimestamp: new Date(), actionType: 'ADD_PARTS', payload: { parts: [{ partId: seal.id, qty: 1 }] } };
    expect((await processSyncBatch(fixedJob.id, [onFixed], admin))[0].status).toBe('REJECTED');
    expect(await ServiceVisitModel.countDocuments({ 'parts.0': { $exists: true } })).toBe(0);
  });
  it('converts an approved estimate and accepted proforma idempotently', async () => {
    const sr = await job(repair);
    const estimate = await EstimateModel.create({ number: 'CONVERT', customerId: customer._id, branchId: branch._id, serviceRequestId: sr._id, financialYear: '2026-27', items: [{ description: 'Repair', qty: 1, unitPrice: 250, lineTotal: 250 }], subtotal: 250, total: 250, status: 'APPROVED' });
    const p1 = await convertEstimateToProforma(estimate.id, admin);
    const p2 = await convertEstimateToProforma(estimate.id, admin);
    expect(p2.id).toBe(p1.id);
    await ProformaInvoiceModel.updateOne({ _id: p1._id }, { status: 'ACCEPTED' });
    const i1 = await convertProformaToInvoice(p1.id, admin);
    const i2 = await convertProformaToInvoice(p1.id, admin);
    expect(i2.id).toBe(i1.id);
    expect(await InvoiceModel.countDocuments()).toBe(1);
  });
  async function vendorInvoice(status: 'PENDING' | 'APPROVED' | 'PAID' = 'APPROVED') {
    const vendor = await VendorModel.create({ companyName: 'Vendor' });
    const inv = await VendorInvoiceModel.create({ number: new Types.ObjectId().toString(), vendorId: vendor._id, serviceRequestIds: [new Types.ObjectId()], amount: 200, commissionBreakup: { grossAmount: 250, commissionRate: 20, commissionAmount: 50, netPayable: 200 }, status });
    return { vendor, inv };
  }
  it('rejects payouts for pending, foreign or already allocated invoices', async () => {
    const { vendor, inv } = await vendorInvoice('PENDING');
    await expect(createVendorPayout({ vendorId: vendor.id, vendorInvoiceIds: [inv.id] }, admin)).rejects.toThrow('approved invoices');
    await approveVendorInvoice(inv.id, admin);
    await expect(createVendorPayout({ vendorId: new Types.ObjectId().toString(), vendorInvoiceIds: [inv.id] }, admin)).rejects.toThrow('approved invoices');
    await createVendorPayout({ vendorId: vendor.id, vendorInvoiceIds: [inv.id] }, admin);
    await expect(createVendorPayout({ vendorId: vendor.id, vendorInvoiceIds: [inv.id] }, admin)).rejects.toThrow('allocated');
  });
  it('pays vendor invoices once and prevents paid invoices being reapproved', async () => {
    const { vendor, inv } = await vendorInvoice();
    const payout = await createVendorPayout({ vendorId: vendor.id, vendorInvoiceIds: [inv.id] }, admin);
    await markPayoutPaid(payout.id, 'BANK-REF-1', admin);
    await markPayoutPaid(payout.id, 'BANK-REF-1', admin);
    expect((await VendorInvoiceModel.findById(inv.id))!.status).toBe('PAID');
    await expect(approveVendorInvoice(inv.id, admin)).rejects.toThrow('Only pending');
    await expect(markPayoutPaid(payout.id, 'DIFFERENT', admin)).rejects.toThrow('another reference');
  });
  it('sends a vendor estimate to the customer with the booked service charge, and only the customer approves it', async () => {
    const vendor = await VendorModel.create({ companyName: 'Field Partner' });
    const owner: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'VENDOR_OWNER', vendorId: vendor.id };
    await UserModel.create({ _id: owner.sub, name: 'Owner', mobile: '9000000200', passwordHash: 'unused', role: 'VENDOR_OWNER', vendorId: vendor._id, status: 'ACTIVE' });
    const sr = await job(repair, { status: 'INSPECTION_COMPLETED', assigneeType: 'VENDOR', assigneeId: vendor._id });
    const staleBill = await ProformaInvoiceModel.create({ number: 'OLD-BILL', customerId: customer._id, branchId: branch._id, serviceRequestId: sr._id, financialYear: '2026-27', items: [{ description: 'Old', qty: 1, unitPrice: 10, lineTotal: 10 }], subtotal: 10, total: 10, status: 'SHARED' });

    const estimate = await createEstimate({ customerId: customer.id, branchId: branch.id, serviceRequestId: sr.id, items: [{ description: 'Compressor labour', qty: 1, unitPrice: 400 }] }, owner);
    // Not approved by anyone yet, and it carries the booked service charge.
    expect(estimate.status).toBe('DRAFT');
    expect(estimate.selfApproved).toBeFalsy();
    expect(estimate.items.map(i => i.description)).toEqual(['Service charge', 'Compressor labour']);
    expect(estimate.items[0].unitPrice).toBe(100);
    expect((await ProformaInvoiceModel.findById(staleBill._id))!.status).toBe('CANCELLED');

    const shared = await shareEstimate(estimate.id, ['WHATSAPP'], owner);
    expect(shared.status).toBe('SHARED');
    expect((await ServiceRequestModel.findById(sr.id))!.status).toBe('AWAITING_CUSTOMER_APPROVAL');

    // The office — super admin included — can't say yes for the customer.
    await expect(respondToEstimate(estimate.id, true, admin)).rejects.toThrow('Only the customer');
    // On site: needs the customer's signature uploaded against this job.
    await expect(approveEstimateOnSite(estimate.id, 'https://files/sig.png', owner)).rejects.toThrow('signature');
    await FileModel.create({ category: 'SIGNATURE', entityType: 'SERVICE_REQUEST', entityId: sr._id, provider: 'LOCAL', key: 'sig', url: 'https://files/sig.png', mimeType: 'image/png', sizeBytes: 10, uploadedBy: owner.sub });
    const approved = await approveEstimateOnSite(estimate.id, 'https://files/sig.png', owner);
    expect(approved).toMatchObject({ status: 'APPROVED', approvedVia: 'ON_SITE_SIGNATURE', approvalSignatureUrl: 'https://files/sig.png' });
    expect((await ServiceRequestModel.findById(sr.id))!.status).toBe('ESTIMATE_APPROVED');
    await updateStatus(sr.id, 'WORK_STARTED', owner);

    const bill = await createDirectInvoice({ customerId: customer.id, branchId: branch.id, serviceRequestId: sr.id, items: [{ description: 'Approved estimate', qty: 1, unitPrice: 1 }] }, owner);
    expect(bill.total).toBe(approved.total);
    expect(bill.items.map(i => i.description).join(' ')).toContain('Service charge');
  });
  it('lets the customer approve a shared estimate in their app', async () => {
    const sr = await job(repair, { status: 'INSPECTION_COMPLETED' });
    const estimate = await createEstimate({ customerId: customer.id, branchId: branch.id, serviceRequestId: sr.id, items: [{ description: 'Gas refill', qty: 1, unitPrice: 900 }] }, admin);
    await shareEstimate(estimate.id, ['WHATSAPP'], admin);
    const approved = await respondToEstimate(estimate.id, true, customerActor);
    expect(approved).toMatchObject({ status: 'APPROVED', approvedVia: 'CUSTOMER_APP' });
  });
  it('keeps estimates off fixed-price bookings for field staff', async () => {
    const vendor = await VendorModel.create({ companyName: 'Field Partner' });
    const owner: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'VENDOR_OWNER', vendorId: vendor.id };
    const sr = await job(fixed, { assigneeType: 'VENDOR', assigneeId: vendor._id });
    await expect(createEstimate({ customerId: customer.id, branchId: branch.id, serviceRequestId: sr.id, items: [{ description: 'Extra', qty: 1, unitPrice: 50 }] }, owner)).rejects.toThrow('fixed price');
    expect(await EstimateModel.countDocuments()).toBe(0);
  });
  it('requires repair estimate approval before starting work', async () => {
    const sr = await job(repair, { status: 'INSPECTION_COMPLETED' });
    await expect(updateStatus(sr.id, 'WORK_STARTED', admin)).rejects.toThrow('approve the repair estimate');
  });
  it('does not let a status-only request mark unpaid work paid', async () => {
    const sr = await job(fixed, { status: 'PAYMENT_PENDING' });
    await expect(updateStatus(sr.id, 'PAID', admin)).rejects.toThrow('verified collection');
  });
  it('commits the receipt, invoice and payment-pending job together', async () => {
    const sr = await job(fixed, { status: 'PAYMENT_PENDING' });
    const bill = await invoice(sr._id);
    await recordPayment(bill.id, { idempotencyKey: 'job-payment-1', amount: 250, method: 'CASH' }, admin);
    // A paid job is closed at once; the happy call no longer holds it open.
    expect((await ServiceRequestModel.findById(sr.id))!.status).toBe('CLOSED');
    expect((await InvoiceModel.findById(bill.id))!.status).toBe('PAID');
    expect(await PaymentReceiptModel.countDocuments()).toBe(1);
  });
  it('adds only customer-approved extras to a fixed booking invoice', async () => {
    const sr = await job();
    await EstimateModel.create({ number: 'EXTRA', customerId: customer._id, branchId: branch._id, serviceRequestId: sr._id, financialYear: '2026-27', items: [{ description: 'Approved extra', qty: 1, unitPrice: 50, lineTotal: 50 }], subtotal: 50, total: 50, status: 'APPROVED' });
    await EstimateModel.create({ number: 'REJECTED', customerId: customer._id, branchId: branch._id, serviceRequestId: sr._id, financialYear: '2026-27', items: [{ description: 'Rejected extra', qty: 1, unitPrice: 100, lineTotal: 100 }], subtotal: 100, total: 100, status: 'REJECTED' });
    const bill = await createDirectInvoice({ customerId: customer.id, branchId: branch.id, serviceRequestId: sr.id, items: [{ description: 'Client tampering', qty: 1, unitPrice: 9999 }] }, admin);
    expect(bill.total).toBe(300);
    expect(bill.items.map(item => item.description).join(' ')).not.toContain('Rejected extra');
  });
});
