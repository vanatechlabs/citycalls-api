import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../../src/app';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import { runMigrations } from '../../src/migrations/runner';
import { customerAppMigrations } from '../../src/migrations/customerApp.migrations';
import { MigrationModel } from '../../src/migrations/runner';
import { assertSlotAvailable, getAppointmentSlots } from '../../src/modules/appointment-slots/appointmentSlots.service';
import { ServiceModel } from '../../src/modules/catalog/catalog.model';
import { MasterModel } from '../../src/modules/config/master.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { BranchModel } from '../../src/modules/organization/organization.model';
import { RegistrationModel } from '../../src/modules/registrations/registration.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { cancelServiceRequest, createServiceRequest, rescheduleServiceRequest } from '../../src/modules/service-requests/serviceRequests.service';
import { assertSlotBookable, withBookedSlot } from '../../src/modules/time-slots';
import { UserModel } from '../../src/modules/users/users.model';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/realtime', () => ({ emitServiceRequestStatusChanged: jest.fn(), emitServiceRequestAssigned: jest.fn(), emitGateAccessChanged: jest.fn(), emitTechnicianLocationUpdated: jest.fn(), emitNotificationNew: jest.fn() }));
jest.mock('../../src/lib/permissionCache', () => ({ getDataScope: (role: string, _module: string, action: string) => (role !== 'CUSTOMER' ? 'ALL' : action === 'view' ? 'OWN' : undefined) }));
jest.mock('../../src/lib/statusEngine', () => ({ assertValidTransition: jest.fn(), getAllowedTransitions: () => [] }));
jest.mock('../../src/lib/numbering', () => { let n = 0; return { getNextNumber: async () => `TEST-${++n}`, currentFinancialYear: () => '2026-27' }; });
jest.mock('../../src/middleware/rateLimit.middleware', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...jest.requireActual('../../src/middleware/rateLimit.middleware'), generalApiRateLimit: pass, publicApiRateLimit: pass };
});

// Wednesday 6 January 2027, 09:00 in India (03:30 UTC).
const WEDNESDAY = '2027-01-06';
const TUESDAY = '2027-01-05';
const THURSDAY = '2027-01-07';
const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);
const setNow = (moment: Date) => jest.useFakeTimers({
  now: moment,
  doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance'],
});

describe('Time slots', () => {
  jest.setTimeout(180000);
  let db: MongoMemoryReplSet;
  const app = createApp();
  const superAdmin: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'SUPER_ADMIN' };
  const office: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'ADMIN' };
  const customerActor: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'CUSTOMER' };
  const address = { line1: 'Test address', city: 'Delhi', state: 'Delhi', pinCode: '110001', country: 'India' };
  let customer: InstanceType<typeof CustomerModel>;
  let branch: InstanceType<typeof BranchModel>;
  let salon: InstanceType<typeof ServiceModel>;
  let ac: InstanceType<typeof ServiceModel>;

  beforeAll(async () => {
    db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(db.getUri());
    await Promise.all([ServiceRequestModel.init(), RegistrationModel.init(), MasterModel.init(), BranchModel.init()]);
  });
  afterAll(async () => { jest.useRealTimers(); await mongoose.disconnect(); await db?.stop(); });
  beforeEach(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
    setNow(at(WEDNESDAY, '09:00'));
    await UserModel.create([
      { _id: superAdmin.sub, name: 'Owner', mobile: '9000000100', passwordHash: 'unused', role: 'SUPER_ADMIN' },
      { _id: office.sub, name: 'Office', mobile: '9000000101', passwordHash: 'unused', role: 'ADMIN' },
      { _id: customerActor.sub, name: 'Customer', mobile: '9000000001', passwordHash: 'unused', role: 'CUSTOMER' },
    ]);
    customer = await CustomerModel.create({ name: 'Customer', userId: customerActor.sub, contacts: [{ mobile: '9000000001', isPrimary: true }] });
    const [beauty, appliances] = await MasterModel.create([
      { masterType: 'SERVICE_CATEGORY', key: 'BEAUTY_SALOON', label: 'Salon' },
      { masterType: 'SERVICE_CATEGORY', key: 'HOME_APPLIANCES', label: 'Home Appliances' },
    ]);
    branch = await BranchModel.create({
      name: 'Delhi', code: 'DEL', active: true, dailyCapacityPerSlot: 2, coverage: { pinCodes: ['110001'] }, serviceCategoryIds: [beauty._id, appliances._id],
      workingHours: [1, 2, 3, 4, 5, 6].map((day) => ({ day, openTime: '10:00', closeTime: '18:00', closed: false })), registeredAddress: { state: 'Delhi' },
    });
    salon = await ServiceModel.create({ name: 'Facial', categoryId: beauty._id, active: true, pricing: { basePrice: 250 } });
    ac = await ServiceModel.create({ name: 'AC service', categoryId: appliances._id, active: true, pricing: { basePrice: 0, inspectionCharge: 100 } });
  });

  const slot = (startTime: string, endTime: string, label: string, meta: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => MasterModel.create({ masterType: 'APPOINTMENT_SLOT', key: `SLOT_${startTime}_${new Types.ObjectId()}`, label, meta: { startTime, endTime, ...meta }, ...extra });
  const morning = (meta: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => slot('10:00', '12:00', '10:00 AM - 12:00 PM', meta, extra);
  const job = (scheduledSlot: string, extra: Record<string, unknown> = {}) => ServiceRequestModel.create({
    number: new Types.ObjectId().toString(), customerId: customer._id, branchId: branch._id, serviceId: ac._id, addressSnapshot: address, source: 'CUSTOMER_APP',
    createdBy: superAdmin.sub, status: 'NEW', scheduledDate: at(WEDNESDAY, '00:00'), scheduledSlot, ...extra,
  });
  const call = (timeSlot: string, extra: Record<string, unknown> = {}) => ({
    registrationNo: new Types.ObjectId().toString(), source: 'WEBSITE', fullName: 'Asha Test', email: 'asha@example.com', phone: '9000000002', address: 'Test address',
    pincode: '110001', city: 'Delhi', state: 'Delhi', serviceName: 'AC Repair', serviceCategory: 'Home Appliances', issues: [], issueDescription: 'Not cooling', preferredDate: at(WEDNESDAY, '00:00'), timeSlot, ...extra,
  });
  const appBooking = (scheduledSlot: string, extra: Record<string, unknown> = {}) => createServiceRequest({
    serviceId: ac.id, customerId: customer.id, addressSnapshot: address, source: 'CUSTOMER_APP', scheduledDate: at(WEDNESDAY, '00:00'), scheduledSlot, ...extra,
  }, customerActor);
  const slotsOn = async (day: string, options: Record<string, unknown> = {}) => (await getAppointmentSlots(branch.id, new Date(day), { reasons: true, ...options })).slots;
  const reasonsOn = async (day: string, options: Record<string, unknown> = {}) => Object.fromEntries((await slotsOn(day, options)).map((row) => [row.label, row.reason]));
  const as = (actor: AccessTokenPayload) => ({ Authorization: `Bearer ${signAccessToken(actor)}` });
  const api = '/api/v1';

  describe('what a branch offers', () => {
    it('never calls a free slot full because it lies outside office hours', async () => {
      await slot('08:00', '10:00', '08:00 AM - 10:00 AM');
      await morning();
      await slot('18:00', '20:00', '06:00 PM - 08:00 PM');
      setNow(at(TUESDAY, '09:00'));
      const slots = await slotsOn(WEDNESDAY, { reasons: false });
      expect(slots.map((row) => [row.label, row.available, row.remaining, row.reason])).toEqual([
        ['08:00 AM - 10:00 AM', true, 2, null], ['10:00 AM - 12:00 PM', true, 2, null], ['06:00 PM - 08:00 PM', true, 2, null],
      ]);
      await expect(assertSlotAvailable(branch.id, at(WEDNESDAY, '00:00'), '06:00 PM - 08:00 PM')).resolves.toBeUndefined();
    });

    it('says why a slot is closed, and shows older apps only what really is full', async () => {
      await slot('08:00', '09:00', 'Started');
      await slot('10:00', '11:00', 'Cutoff', { cutoffMinutes: 90 });
      await slot('12:00', '13:00', 'Blocked', { blocks: [{ id: 'b1', reason: 'Team training', startsAt: at(WEDNESDAY, '11:00'), endsAt: at(WEDNESDAY, '12:30'), branchIds: [] }] });
      await slot('14:00', '15:00', 'Full', { capacity: 1 });
      await slot('16:00', '17:00', 'Open');
      await job('Full');
      expect(await reasonsOn(WEDNESDAY)).toEqual({ Started: 'STARTED', Cutoff: 'CUTOFF', Blocked: 'BLOCKED', Full: 'FULL', Open: null });

      const { body } = await request(app).get(`${api}/appointment-slots`).set(as(customerActor)).query({ branchId: branch.id, date: WEDNESDAY }).expect(200);
      expect(body.data.slots.map((row: { label: string; available: boolean }) => [row.label, row.available])).toEqual([['Full', false], ['Open', true]]);
      // The released app reads exactly these fields.
      expect(body.data.slots[1]).toEqual({ key: expect.any(String), label: 'Open', startTime: '16:00', endTime: '17:00', capacity: 2, booked: 0, remaining: 2, available: true, reason: null });
      expect(body.data.dayClosed).toBe(false);

      for (const [label, code] of [['Started', 'SLOT_PAST'], ['Cutoff', 'SLOT_CUTOFF'], ['Blocked', 'SLOT_BLOCKED'], ['Full', 'SLOT_FULL'], ['Unknown', 'INVALID_SLOT']]) {
        await expect(assertSlotAvailable(branch.id, at(WEDNESDAY, '00:00'), label)).rejects.toMatchObject({ statusCode: 409, errors: [expect.objectContaining({ code })] });
      }
    });

    it('lives on the India day when the server clock still says yesterday', async () => {
      await slot('00:30', '02:00', 'Night');
      await morning({ weekdays: [3] });
      // 01:00 on Wednesday in India is 19:30 on Tuesday in UTC.
      setNow(new Date('2027-01-05T19:30:00Z'));
      expect(await getAppointmentSlots(branch.id, new Date(TUESDAY))).toEqual({ dayClosed: true, slots: [] });
      expect(await reasonsOn(WEDNESDAY)).toEqual({ Night: 'STARTED', '10:00 AM - 12:00 PM': null });
      await expect(assertSlotAvailable(branch.id, new Date('2027-01-05T18:00:00Z'), 'Night')).rejects.toThrow('today or a future date');
    });

    it('closes booking the chosen time before the start', async () => {
      await morning({ cutoffMinutes: 60 });
      setNow(at(WEDNESDAY, '08:59'));
      expect(await reasonsOn(WEDNESDAY)).toEqual({ '10:00 AM - 12:00 PM': null });
      setNow(at(WEDNESDAY, '09:00'));
      expect(await reasonsOn(WEDNESDAY)).toEqual({ '10:00 AM - 12:00 PM': 'CUTOFF' });
      expect(await reasonsOn(THURSDAY)).toEqual({ '10:00 AM - 12:00 PM': null });
    });

    it('keeps a block to its own time and branches', async () => {
      const other = await BranchModel.create({ name: 'Noida', code: 'NOI', active: true, dailyCapacityPerSlot: 2, coverage: { pinCodes: ['201301'] } });
      await morning({ blocks: [{ id: 'b1', reason: 'Rain', startsAt: at(WEDNESDAY, '00:00'), endsAt: at(THURSDAY, '00:00'), branchIds: [branch.id] }] });
      expect(await reasonsOn(WEDNESDAY)).toEqual({ '10:00 AM - 12:00 PM': 'BLOCKED' });
      expect(await reasonsOn(THURSDAY)).toEqual({ '10:00 AM - 12:00 PM': null });
      expect((await getAppointmentSlots(other.id, new Date(WEDNESDAY))).slots[0].available).toBe(true);
    });

    it('follows weekday, service, branch and pincode rules, and leaves out what is not offered', async () => {
      await morning({ weekdays: [4] });
      await slot('12:00', '14:00', 'Salon only', { businessCategories: ['HIGLOW'] });
      await slot('14:00', '16:00', 'AC only', { serviceIds: [ac.id] });
      await slot('16:00', '18:00', 'Elsewhere', { branchIds: [new Types.ObjectId().toString()] });
      await slot('18:00', '20:00', 'Near', { pincodes: ['110001'] });
      await slot('20:00', '21:00', 'Switched off', {}, { active: false });
      expect(Object.keys(await reasonsOn(WEDNESDAY, { serviceId: salon.id, pincode: '110001' }))).toEqual(['Salon only', 'Near']);
      expect(Object.keys(await reasonsOn(WEDNESDAY, { serviceId: ac.id, pincode: '110002' }))).toEqual(['AC only']);
      expect(Object.keys(await reasonsOn(THURSDAY, { serviceId: ac.id, pincode: '110001' }))).toEqual(['10:00 AM - 12:00 PM', 'AC only', 'Near']);
      await expect(assertSlotAvailable(branch.id, at(WEDNESDAY, '00:00'), 'Salon only', undefined, undefined, { serviceId: ac.id }))
        .rejects.toMatchObject({ errors: [expect.objectContaining({ code: 'SLOT_NOT_FOR_SERVICE' })] });
    });

    it('stays shut on branch holidays and closed days', async () => {
      await morning();
      branch.holidays = [at(THURSDAY, '00:00')];
      await branch.save();
      expect(await getAppointmentSlots(branch.id, new Date(THURSDAY))).toEqual({ dayClosed: true, slots: [] });
      expect(await getAppointmentSlots(branch.id, new Date('2027-01-10'))).toEqual({ dayClosed: true, slots: [] });
      await expect(assertSlotBookable({ date: THURSDAY, slot: '10:00 AM - 12:00 PM', pincode: '110001' })).rejects.toMatchObject({ errors: [expect.objectContaining({ code: 'SLOT_DAY_CLOSED' })] });
    });
  });

  describe('one count for every channel', () => {
    it('counts app, office and website bookings together, each once', async () => {
      await morning({ capacity: 5 });
      await job('10:00 AM - 12:00 PM');
      await job('10:00 AM - 12:00 PM', { status: 'CANCELLED' });
      const converted = await RegistrationModel.create(call('10:00 AM - 12:00 PM'));
      const itsJob = await job('10:00 AM - 12:00 PM', { source: 'WEBSITE', registrationId: converted._id });
      await RegistrationModel.updateOne({ _id: converted._id }, { serviceRequestId: itsJob._id });
      await RegistrationModel.create(call('10:00 am – 12:00 pm'));
      await RegistrationModel.create(call('10:00 AM - 12:00 PM', { status: 'CANCELLED' }));
      await RegistrationModel.create(call('10:00 AM - 12:00 PM', { pincode: '400001' }));
      const { body } = await request(app).get(`${api}/time-slots/usage`).set(as(office)).query({ date: WEDNESDAY, branchId: branch.id }).expect(200);
      expect(body.data.branches[0].slots[0]).toMatchObject({ capacity: 5, booked: 3, free: 2, byChannel: { APP: 1, CRM: 1, WEBSITE: 1 }, reason: null });
    });

    it('sells the last place once when the app and the website book at the same moment', async () => {
      for (let round = 0; round < 4; round += 1) {
        await Promise.all([ServiceRequestModel.deleteMany({}), RegistrationModel.deleteMany({}), MasterModel.deleteMany({ masterType: 'APPOINTMENT_SLOT' })]);
        const label = '10:00 AM - 12:00 PM';
        await morning({ capacity: 3 });
        await job(label);
        await RegistrationModel.create(call(label));
        const website = () => withBookedSlot({ date: WEDNESDAY, slot: label, pincode: '110001', serviceName: 'AC Repair' }, async (session) => (await RegistrationModel.create([call(label)], { session }))[0]);
        const results = await Promise.allSettled([appBooking(label), website(), appBooking(label), website()]);
        expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
        for (const row of results) if (row.status === 'rejected') expect(row.reason).toMatchObject({ errors: [expect.objectContaining({ code: 'SLOT_FULL' })] });
        expect(await ServiceRequestModel.countDocuments() + await RegistrationModel.countDocuments()).toBe(3);
      }
    });

    it('gives the place back when a booking is cancelled', async () => {
      await morning({ capacity: 1 });
      const booked = await appBooking('10:00 AM - 12:00 PM');
      await expect(appBooking('10:00 AM - 12:00 PM')).rejects.toThrow('fully booked');
      await cancelServiceRequest(booked.id, 'Customer asked', superAdmin);
      await expect(appBooking('10:00 AM - 12:00 PM')).resolves.toBeDefined();
    });

    it('lets go of a place held by an online payment that never came', async () => {
      await morning({ capacity: 1 });
      const payment = (updatedAt: Date) => ({ mode: 'ONLINE', status: 'PENDING', amount: 500, updatedAt });
      const row = await RegistrationModel.create(call('10:00 AM - 12:00 PM', { payment: payment(at(WEDNESDAY, '08:45')) }));
      expect(await reasonsOn(WEDNESDAY)).toEqual({ '10:00 AM - 12:00 PM': 'FULL' });
      await RegistrationModel.updateOne({ _id: row._id }, { 'payment.updatedAt': at(WEDNESDAY, '08:15') });
      expect(await reasonsOn(WEDNESDAY)).toEqual({ '10:00 AM - 12:00 PM': null });
    });

    it('does not let a booking compete with itself', async () => {
      await morning({ capacity: 1 });
      await slot('14:00', '16:00', 'Afternoon', { capacity: 1 });
      const booked = await appBooking('10:00 AM - 12:00 PM');
      expect(await reasonsOn(WEDNESDAY)).toEqual({ '10:00 AM - 12:00 PM': 'FULL', Afternoon: null });
      expect(await reasonsOn(WEDNESDAY, { serviceRequestId: booked.id })).toEqual({ '10:00 AM - 12:00 PM': null, Afternoon: null });
      await expect(rescheduleServiceRequest(booked.id, { scheduledDate: at(WEDNESDAY, '00:00'), scheduledSlot: '10:00 AM - 12:00 PM', reason: 'Same time' }, superAdmin)).resolves.toBeDefined();
      await rescheduleServiceRequest(booked.id, { scheduledDate: at(WEDNESDAY, '00:00'), scheduledSlot: 'Afternoon', reason: 'Later' }, superAdmin);
      expect(await reasonsOn(WEDNESDAY)).toEqual({ '10:00 AM - 12:00 PM': null, Afternoon: 'FULL' });

      // Turning a phone call into a job keeps the call's own place.
      const phoned = await RegistrationModel.create(call('10:00 AM - 12:00 PM', { source: 'ADMIN' }));
      await expect(assertSlotAvailable(branch.id, at(WEDNESDAY, '00:00'), '10:00 AM - 12:00 PM')).rejects.toThrow('fully booked');
      await expect(assertSlotAvailable(branch.id, at(WEDNESDAY, '00:00'), '10:00 AM - 12:00 PM', undefined, undefined, { registrationId: phoned.id })).resolves.toBeUndefined();
      await expect(assertSlotBookable({ date: WEDNESDAY, slot: '10:00 AM - 12:00 PM', pincode: '110001', excludeRegistrationId: phoned.id })).resolves.toMatchObject({ branchId: branch.id });
    });

    it('still finds the slot of bookings made with an older name or the website’s own windows', async () => {
      const saved = await morning({ capacity: 5 });
      await job('10:00 AM - 12:00 PM');
      await RegistrationModel.create(call('11:00 AM - 01:00 PM'));
      await request(app).patch(`${api}/time-slots/${saved.id}`).set(as(office)).send({ label: 'Late morning' }).expect(200);
      const [row] = await slotsOn(WEDNESDAY);
      expect(row).toMatchObject({ label: 'Late morning', booked: 2 });
      await expect(assertSlotBookable({ date: WEDNESDAY, slot: '10:00 AM - 12:00 PM', pincode: '110001' })).resolves.toMatchObject({ label: 'Late morning' });
    });
  });

  describe('the website', () => {
    it('gets open times without any counts', async () => {
      await morning({ capacity: 1 });
      await slot('14:00', '16:00', 'Afternoon', { businessCategories: ['HIGLOW'] });
      await job('10:00 AM - 12:00 PM');
      const get = (query: Record<string, string>) => request(app).get(`${api}/public/time-slots`).query(query);
      const { body } = await get({ date: WEDNESDAY, pincode: '110001', serviceName: 'Facial', serviceCategory: 'Beauty' }).expect(200);
      expect(body.data).toEqual({
        date: WEDNESDAY, dayClosed: false,
        slots: [
          { key: expect.any(String), label: '10:00 AM - 12:00 PM', startTime: '10:00', endTime: '12:00', available: false, reason: 'FULL' },
          { key: expect.any(String), label: 'Afternoon', startTime: '14:00', endTime: '16:00', available: true, reason: null },
        ],
      });
      expect((await get({ date: WEDNESDAY, pincode: '110001', serviceName: 'AC Repair' }).expect(200)).body.data.slots).toHaveLength(1);
      expect((await get({ date: TUESDAY }).expect(200)).body.data).toEqual({ date: TUESDAY, dayClosed: true, slots: [] });
      // Before a pincode is known, and where no branch covers it: the times themselves.
      expect((await get({ date: THURSDAY }).expect(200)).body.data.slots[0]).toMatchObject({ available: true });
      expect((await get({ date: WEDNESDAY, pincode: '999999' }).expect(200)).body.data.slots[0]).toMatchObject({ label: '10:00 AM - 12:00 PM', available: true });
      await get({ date: '6 Jan' }).expect(422);
      await get({ date: '2027-02-31' }).expect(422);
    });
  });

  describe('managing the list in Masters', () => {
    const add = (body: Record<string, unknown>, actor = office) => request(app).post(`${api}/time-slots`).set(as(actor)).send(body);

    it('adds a slot from two times and refuses times that overlap or run backwards', async () => {
      const { body } = await add({ startTime: '08:00', endTime: '10:00' }).expect(201);
      expect(body.data).toMatchObject({ key: 'SLOT_08_10', label: '08:00 AM - 10:00 AM', active: true, capacity: null, cutoffMinutes: 0, weekdays: [], businessCategories: [] });
      expect((await add({ startTime: '09:00', endTime: '11:00' }).expect(409)).body.message).toContain('overlap with "08:00 AM - 10:00 AM"');
      expect((await add({ startTime: '12:00', endTime: '11:00' }).expect(422)).body.errors[0].message).toBe('The end time must be after the start time');
      await add({ startTime: '12:00', endTime: '14:00', capacity: 0 }).expect(422);
      await add({ startTime: '12:00', endTime: '14:00', surprise: true }).expect(422);
      await add({ startTime: '10:00', endTime: '12:00' }).expect(201);
      // The same hours are fine for days, services or branches that never meet.
      await add({ startTime: '15:00', endTime: '17:00', weekdays: [0, 6] }).expect(201);
      await add({ startTime: '15:00', endTime: '18:00', weekdays: [1, 2] }).expect(201);
      await add({ startTime: '15:30', endTime: '16:00', weekdays: [6] }).expect(409);
      await add({ startTime: '18:00', endTime: '20:00', businessCategories: ['HIGLOW'] }).expect(201);
      await add({ startTime: '18:00', endTime: '19:00', serviceIds: [ac.id] }).expect(201);
      await add({ startTime: '19:00', endTime: '21:00', serviceIds: [salon.id] }).expect(409);
      await add({ startTime: '08:00', endTime: '09:00' }, customerActor).expect(403);
    });

    it('lets only one of two overlapping additions through', async () => {
      const results = await Promise.all([add({ startTime: '10:00', endTime: '12:00' }), add({ startTime: '11:00', endTime: '13:00' }), add({ startTime: '11:30', endTime: '12:30' })]);
      expect(results.map((row) => row.status).sort()).toEqual([201, 409, 409]);
    });

    it('keeps the general Masters API on the same record and the same rules', async () => {
      const { body } = await add({ startTime: '10:00', endTime: '12:00', capacity: 4, cutoffMinutes: 30 }).expect(201);
      const id = body.data.id;
      const masters = `${api}/masters/APPOINTMENT_SLOT`;
      await request(app).patch(`${masters}/${id}`).set(as(office)).send({ sortOrder: 3, meta: { startTime: '10:00', endTime: '12:30' } }).expect(200);
      expect((await request(app).get(`${api}/time-slots`).set(as(office)).expect(200)).body.data[0]).toMatchObject({ id, order: 3, endTime: '12:30', capacity: 4, cutoffMinutes: 30, label: '10:00 AM - 12:30 PM' });
      await request(app).post(masters).set(as(office)).send({ key: 'CLASH', label: '12:00 PM - 01:00 PM' }).expect(409);
      await request(app).post(masters).set(as(office)).send({ key: 'WORDS', label: 'Evening' }).expect(422);
      const made = await request(app).post(masters).set(as(office)).send({ key: 'EVENING', label: '06:00 PM - 08:00 PM' }).expect(201);
      expect(made.body.data).toMatchObject({ key: 'EVENING', masterType: 'APPOINTMENT_SLOT', meta: { startTime: '18:00', endTime: '20:00' } });
    });

    it('shows customers the order the office chose', async () => {
      const ids: string[] = [];
      for (const [startTime, endTime] of [['08:00', '10:00'], ['10:00', '12:00'], ['12:00', '14:00']]) ids.push((await add({ startTime, endTime }).expect(201)).body.data.id);
      const reorder = (list: string[], actor = office) => request(app).post(`${api}/time-slots/reorder`).set(as(actor)).send({ ids: list });
      expect((await reorder([ids[2], ids[0], ids[1]]).expect(200)).body.data.map((row: { id: string }) => row.id)).toEqual([ids[2], ids[0], ids[1]]);
      expect((await slotsOn(THURSDAY)).map((row) => row.startTime)).toEqual(['12:00', '08:00', '10:00']);
      const website = await request(app).get(`${api}/public/time-slots`).query({ date: THURSDAY }).expect(200);
      expect(website.body.data.slots.map((row: { startTime: string }) => row.startTime)).toEqual(['12:00', '08:00', '10:00']);
      // Half a list, or one that names a slot twice, would leave the order to chance.
      expect((await reorder(ids.slice(0, 2)).expect(409)).body.message).toContain('Reload');
      await reorder([ids[0], ids[0], ids[1]]).expect(422);
      await reorder(ids, customerActor).expect(403);
    });

    it('closes a slot for a while with a reason and opens it again', async () => {
      const { body } = await add({ startTime: '10:00', endTime: '12:00' }).expect(201);
      const blocks = `${api}/time-slots/${body.data.id}/blocks`;
      await request(app).post(blocks).set(as(office)).send({ reason: 'No staff', startsAt: at(WEDNESDAY, '12:00'), endsAt: at(WEDNESDAY, '11:00') }).expect(422);
      const blocked = await request(app).post(blocks).set(as(office)).send({ reason: 'No staff', endsAt: at(THURSDAY, '00:00') }).expect(201);
      expect(blocked.body.data.blocks[0]).toMatchObject({ reason: 'No staff', createdBy: 'Office' });
      expect(await reasonsOn(WEDNESDAY)).toEqual({ '10:00 AM - 12:00 PM': 'BLOCKED' });
      const blockId = blocked.body.data.blocks[0].id;
      await request(app).delete(`${blocks}/${blockId}`).set(as(office)).expect(403);
      await request(app).post(`${blocks}/${blockId}/end`).set(as(office)).expect(200);
      expect(await reasonsOn(WEDNESDAY)).toEqual({ '10:00 AM - 12:00 PM': null });
      expect((await request(app).delete(`${blocks}/${blockId}`).set(as(superAdmin)).expect(200)).body.data === undefined).toBe(false);
      expect((await MasterModel.findById(body.data.id))!.meta.blocks).toEqual([]);
    });

    it('deletes for a Super Admin only, and never a slot with coming bookings', async () => {
      const { body } = await add({ startTime: '10:00', endTime: '12:00' }).expect(201);
      const url = `${api}/time-slots/${body.data.id}`;
      const booked = await job('10:00 AM - 12:00 PM');
      await request(app).delete(url).set(as(office)).expect(403);
      expect((await request(app).delete(url).set(as(superAdmin)).expect(409)).body.message).toContain('1 coming booking');
      await request(app).delete(`${api}/masters/APPOINTMENT_SLOT/${body.data.id}`).set(as(superAdmin)).expect(409);
      await ServiceRequestModel.updateOne({ _id: booked._id }, { status: 'CANCELLED' });
      await request(app).delete(url).set(as(superAdmin)).expect(200);
      expect(await MasterModel.countDocuments({ masterType: 'APPOINTMENT_SLOT' })).toBe(0);
    });
  });

  describe('moving existing data over', () => {
    const migrate = async () => {
      await MigrationModel.deleteMany({});
      const { done, failed } = await runMigrations(customerAppMigrations);
      expect(failed).toEqual([]);
      expect(done).toEqual(customerAppMigrations.map((m) => m.id));
      return (await MigrationModel.findById('2026-12-31-time-slots').lean())!.result!;
    };

    it('keeps the times of a branch that had its own windows, and changes nothing the second time', async () => {
      await slot('06:00', '07:30', 'Dawn');
      const typed = await MasterModel.create({ masterType: 'APPOINTMENT_SLOT', key: 'TYPED', label: '08:00 PM - 09:00 PM', meta: null });
      const words = await MasterModel.create({ masterType: 'APPOINTMENT_SLOT', key: 'WORDS', label: 'Evening' });
      const chosen = await BranchModel.create({ name: 'Own length', code: 'OWN', slotMinutes: 60, workingHours: branch.workingHours, coverage: { pinCodes: [] } });
      expect(await migrate()).toMatchObject({ keptTwoHourWindows: ['Delhi'], timesFilled: 1 });
      expect((await BranchModel.findById(branch.id))!.slotMinutes).toBe(120);
      expect((await BranchModel.findById(chosen.id))!.slotMinutes).toBe(60);
      expect((await MasterModel.findById(typed.id))!.meta).toEqual({ startTime: '20:00', endTime: '21:00' });
      expect((await MasterModel.findById(words.id))!.meta ?? {}).toEqual({});
      expect((await slotsOn(WEDNESDAY)).map((row) => row.label)).toEqual(['10:00 AM – 12:00 PM', '12:00 PM – 2:00 PM', '2:00 PM – 4:00 PM', '4:00 PM – 6:00 PM']);

      // Something the office changed afterwards stays, also when it runs again.
      await MasterModel.updateOne({ _id: typed._id }, { 'meta.endTime': '21:30' });
      const before = [await MasterModel.find().sort({ _id: 1 }).lean(), await BranchModel.find().sort({ _id: 1 }).lean()];
      expect(await migrate()).toMatchObject({ keptTwoHourWindows: [], timesFilled: 0 });
      expect([await MasterModel.find().sort({ _id: 1 }).lean(), await BranchModel.find().sort({ _id: 1 }).lean()]).toEqual(before);
    });

    it('leaves a branch alone whose slots already come from the list', async () => {
      await slot('08:00', '10:00', '08:00 AM - 10:00 AM');
      await morning();
      expect(await migrate()).toMatchObject({ keptTwoHourWindows: [], nowOffersMoreTimes: ['Delhi'], timesFilled: 0 });
      expect((await BranchModel.findById(branch.id))!.slotMinutes).toBeUndefined();
    });
  });
});
