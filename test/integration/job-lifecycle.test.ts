import request from 'supertest';
import { createApp } from '../../src/app';
import { lifecycleMigrations } from '../../src/migrations/lifecycle.migrations';
import { ActivityLogModel } from '../../src/modules/audit/activityLog.model';
import { MasterModel } from '../../src/modules/config/master.model';
import { getDispatchSettings } from '../../src/modules/dispatch/dispatchSettings';
import { DispatchQueueModel } from '../../src/modules/dispatch/dispatchQueue.model';
import { ServiceVisitModel } from '../../src/modules/field-execution/serviceVisits.model';
import { recordPayment, recordVerifiedGatewayPayment } from '../../src/modules/finance/payments.service';
import { InvoiceModel } from '../../src/modules/finance/invoices.model';
import { HappyCallModel } from '../../src/modules/follow-up/happyCalls.model';
import { NotificationTemplateModel } from '../../src/modules/notifications/notificationTemplates.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { updateStatus } from '../../src/modules/service-requests/serviceRequests.service';
import { VendorInvoiceModel, VendorPayoutModel } from '../../src/modules/vendors/vendorFinance.model';
import { connectTestReplicaSet, disconnectTestDb } from '../setup/testDb';
import { inDays, later, makeCompany, makeEmployee, makeJob, payload, setDispatch, setUpRealRules, setUpWorld, termitePerson, World } from '../setup/jobs';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/pdfGenerator', () => ({ generateDocumentPdf: jest.fn(async () => '/test.pdf') }));

const app = createApp();

describe('From the visit to the closed job, and back again', () => {
  jest.setTimeout(120_000);
  let world: World;
  let technician: Awaited<ReturnType<typeof makeEmployee>>;

  beforeAll(async () => { await connectTestReplicaSet(); await setUpRealRules(); });
  afterAll(disconnectTestDb);
  beforeEach(async () => { world = await setUpWorld(); await setDispatch(); technician = await makeEmployee(world, 'Technician'); });

  const reload = (id: string) => ServiceRequestModel.findById(id).lean().orFail();
  const agreed = { mode: 'FIXED', total: 499, unitPrice: 499, items: [] };
  const theirs = (status: string, more: object = {}) => makeJob(world, { status, assigneeType: 'EMPLOYEE', assigneeId: technician.employeeId, assignedAt: later(-90), acceptedAt: later(-80), ...more });
  const office = (id: string, body: object, by = world.manager) => request(app).patch(`/api/v1/service-requests/${id}/office-status`).set(by.header).send(body);
  const reopen = (id: string, body: object, by = world.admin) => request(app).post(`/api/v1/service-requests/${id}/reopen`).set(by.header).send({ reason: 'Problem is back', ...body });

  describe('the office moving a visit', () => {
    beforeEach(() => MasterModel.create({ masterType: 'APPOINTMENT_SLOT', key: 'AFTERNOON', label: '2:00 PM - 4:00 PM', meta: { startTime: '14:00', endTime: '16:00' } }));
    const move = (id: string, by = world.admin) => request(app).patch(`/api/v1/service-requests/${id}/reschedule`).set(by.header).send({ scheduledDate: inDays(3), scheduledSlot: '2:00 PM - 4:00 PM', reason: 'Customer asked' });

    it('only changes the time while nobody has set off, and marks an agreed visit as moved', async () => {
      for (const [status, after] of [['ASSIGNED_TO_EMPLOYEE', 'ASSIGNED_TO_EMPLOYEE'], ['ACCEPTED', 'ACCEPTED'], ['RESCHEDULED', 'RESCHEDULED'], ['APPOINTMENT_SCHEDULED', 'RESCHEDULED'], ['CUSTOMER_UNAVAILABLE', 'RESCHEDULED']]) {
        const job = await theirs(status);
        const res = await move(job.id);
        expect([status, res.status, res.body.message]).toEqual([status, 200, expect.any(String)]);
        const saved = await reload(job.id);
        expect(saved).toMatchObject({ status: after, scheduledSlot: '2:00 PM - 4:00 PM' });
        expect(String(saved.assigneeId)).toBe(technician.employeeId);
        expect(await ActivityLogModel.countDocuments({ entityId: job._id, action: status === after ? 'VISIT_MOVED' : 'STATUS_CHANGED', reason: 'Customer asked' })).toBe(1);
      }
    });

    it('is refused once the technician is on the way, to customers without an agreed visit and to other branches', async () => {
      expect((await move((await theirs('TECHNICIAN_EN_ROUTE')).id)).status).toBe(409);
      const job = await theirs('ACCEPTED');
      expect((await move(job.id, world.customerUser)).status).toBeGreaterThanOrEqual(400);
      expect((await move(job.id, world.otherManager)).status).toBe(404);
      expect((await reload(job.id)).scheduledSlot).not.toBe('2:00 PM - 4:00 PM');
    });
  });

  describe('the office marking a step for the technician', () => {
    it('walks the same steps as the app, and refuses a jump', async () => {
      const job = await theirs('ACCEPTED', { bookingPrice: agreed });
      const jump = await office(job.id, { to: 'COMPLETED', reason: 'Rang in', completion: { note: 'Customer confirmed on the phone' } });
      expect(jump.status).toBe(409);
      expect(jump.body.errors[0].code).toBe('INVALID_TRANSITION');
      expect(jump.body.message).toBe('This job is at "accepted", so it can\'t be marked "Work finished". Possible now: On the way.');
      expect(await reload(job.id)).toMatchObject({ status: 'ACCEPTED' });

      for (const [to, status] of [['EN_ROUTE', 'TECHNICIAN_EN_ROUTE'], ['ARRIVED', 'TECHNICIAN_ARRIVED'], ['WORK_STARTED', 'WORK_STARTED'], ['ON_HOLD', 'ON_HOLD'], ['WORK_STARTED', 'WORK_IN_PROGRESS']]) {
        const res = await office(job.id, { to, reason: 'Phone is off' });
        expect([to, res.status, res.body.data?.status]).toEqual([to, 200, status]);
      }
      const missingNote = await office(job.id, { to: 'COMPLETED', reason: 'Rang in' });
      expect(missingNote.status).toBe(422);
      const done = await office(job.id, { to: 'COMPLETED', reason: 'Rang in', completion: { note: 'Customer confirmed on the phone', collected: 499 } });
      expect(done.status).toBe(200);
      const finished = await reload(job.id);
      expect(finished).toMatchObject({ status: 'PAYMENT_PENDING' });
      for (const at of ['enRouteAt', 'arrivedAt', 'workStartedAt', 'completedAt'] as const) expect(finished[at]).toBeInstanceOf(Date);

      const visit = await ServiceVisitModel.findOne({ serviceRequestId: job.id }).lean().orFail();
      expect(visit.completionProof).toMatchObject({ type: 'OFFICE_CONFIRMED', note: 'Customer confirmed on the phone Technician says ₹499 was collected.' });
      // Noted only: money is recorded under Finance.
      expect(finished.closedAt).toBeUndefined();
      const log = await ActivityLogModel.find({ entityId: job._id, action: 'STATUS_CHANGED' }).lean();
      expect(log.every((l) => l.sourceApp === 'CRM' && String(l.userId) === world.manager.id && l.reason)).toBe(true);
    });

    it('is for the office of that branch only', async () => {
      const job = await theirs('ACCEPTED');
      const body = { to: 'EN_ROUTE', reason: 'Rang in' };
      expect((await office(job.id, body, world.otherManager)).status).toBe(404);
      expect((await office(job.id, body, technician)).status).toBe(403);
      expect((await office(job.id, body, world.customerUser)).status).toBe(403);
      expect(await reload(job.id)).toMatchObject({ status: 'ACCEPTED' });
    });

    it('does nothing at all when one of the steps fails', async () => {
      // No price agreed and no approved estimate: the inspection steps before it are not saved either.
      const unpriced = await theirs('TECHNICIAN_ARRIVED');
      const early = await office(unpriced.id, { to: 'WORK_STARTED', reason: 'Rang in' });
      expect([early.status, early.body.errors[0].code]).toEqual([409, 'ESTIMATE_APPROVAL_REQUIRED']);
      expect(await reload(unpriced.id)).toMatchObject({ status: 'TECHNICIAN_ARRIVED' });
      expect(await ActivityLogModel.countDocuments({ entityId: unpriced._id })).toBe(0);

      const job = await theirs('WORK_IN_PROGRESS');
      // Two people press "Work finished" at the same moment.
      const body = { to: 'COMPLETED', reason: 'Rang in', completion: { note: 'Seen on site' } };
      const results = await Promise.all([office(job.id, body), office(job.id, body, world.admin)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await ServiceVisitModel.countDocuments({ serviceRequestId: job.id })).toBe(1);
      expect(await HappyCallModel.countDocuments({ serviceRequestId: job.id })).toBe(1);
    });
  });

  it('refuses an assigned status without a person', async () => {
    const job = await makeJob(world);
    const res = await request(app).patch(`/api/v1/service-requests/${job.id}/status`).set(world.admin.header).send({ toStatus: 'ASSIGNED_TO_EMPLOYEE' });
    expect(res.status).toBe(409);
    expect(res.body.errors[0].code).toBe('ASSIGNEE_REQUIRED');
  });

  it('closes a job when it is paid, with the happy call still to be made', async () => {
    const job = await theirs('WORK_IN_PROGRESS');
    await office(job.id, { to: 'COMPLETED', reason: 'Rang in', completion: { note: 'Customer confirmed' } });
    const invoice = await InvoiceModel.create({
      number: 'TI-1', customerId: world.customer._id, branchId: world.branch._id, serviceRequestId: job._id, financialYear: '2026-27',
      items: [{ description: 'AC service', qty: 1, unitPrice: 499, lineTotal: 499 }], subtotal: 499, total: 499, status: 'ISSUED', pdfUrl: '/test.pdf',
    });
    // Not before the money is there, whoever asks.
    const early = await request(app).patch(`/api/v1/service-requests/${job.id}/status`).set(world.admin.header).send({ toStatus: 'PAID' });
    expect([early.status, early.body.errors[0].code]).toEqual([409, 'PAYMENT_REQUIRED']);
    // A part in the office, the rest online: the gateway has no role of its own.
    await recordPayment(invoice.id, { idempotencyKey: 'test-pay-1', amount: 200, method: 'CASH' }, payload(world.admin));
    expect(await reload(job.id)).toMatchObject({ status: 'PARTIALLY_PAID' });
    await recordVerifiedGatewayPayment(invoice.id, { idempotencyKey: 'test-pay-2', amount: 299, method: 'GATEWAY' }, payload(world.customerUser));
    const closed = await reload(job.id);
    expect(closed).toMatchObject({ status: 'CLOSED' });
    expect(closed.closedAt).toBeInstanceOf(Date);
    const call = await HappyCallModel.findOne({ serviceRequestId: job.id }).lean().orFail();
    expect(call.outcomeStatus).toBe('PENDING');

    // Making the call later changes the call, not the job.
    const made = await request(app).patch(`/api/v1/happy-calls/${call._id}/outcome`).set(world.admin.header).send({ outcomeStatus: 'SUCCESSFUL', customerSatisfaction: 5, remarks: 'All fine' });
    expect(made.status).toBe(200);
    expect(await HappyCallModel.findById(call._id).lean()).toMatchObject({ outcomeStatus: 'SUCCESSFUL' });
    expect((await reload(job.id)).status).toBe('CLOSED');
  });

  describe('migrations', () => {
    const run = async (slug: string) => lifecycleMigrations.find((m) => m.id === `2026-12-31-${slug}`)!.up();

    it('closes jobs stuck behind a happy call, once', async () => {
      const paidAt = inDays(-3);
      const stuck = await Promise.all(['PAID', 'FOLLOW_UP_PENDING', 'HAPPY_CALL_PENDING'].map((status) => theirs(status, { completedAt: paidAt })));
      const unpaid = await theirs('PAYMENT_PENDING');
      const call = await HappyCallModel.create({ serviceRequestId: stuck[2]._id, customerId: world.customer._id });
      const before = await reload(stuck[0].id);

      expect(await run('close-paid-jobs')).toEqual({ closed: 3 });
      expect(await run('close-paid-jobs')).toEqual({ closed: 0 });
      for (const job of stuck) {
        expect(await reload(job.id)).toMatchObject({ status: 'CLOSED', closedAt: expect.any(Date) });
        expect(await ActivityLogModel.countDocuments({ entityId: job._id, 'newValue.status': 'CLOSED' })).toBe(1);
      }
      // Old jobs don't look as if somebody worked on them today.
      expect((await reload(stuck[0].id)).updatedAt).toEqual(before.updatedAt);
      expect((await reload(unpaid.id)).status).toBe('PAYMENT_PENDING');
      expect(await HappyCallModel.findById(call.id).lean()).toMatchObject({ status: call.status });
    });

    it('gives old happy calls an outcome, adds the office alert and starts automatic assignment, twice without harm', async () => {
      const callDate = inDays(-2);
      const old = await HappyCallModel.create({ serviceRequestId: (await theirs('CLOSED'))._id, customerId: world.customer._id });
      await HappyCallModel.collection.updateOne({ _id: old._id }, { $set: { status: 'COMPLETED', callDate, customerSatisfaction: 5 }, $unset: { outcomeStatus: 1, attempts: 1 } });
      await HappyCallModel.create({ serviceRequestId: (await theirs('CLOSED'))._id, customerId: world.customer._id });
      expect(await run('happy-call-outcomes')).toEqual({ calls: 1 });
      expect(await run('happy-call-outcomes')).toEqual({ calls: 0 });
      const migrated = await HappyCallModel.findById(old._id).lean().orFail();
      expect(migrated.outcomeStatus).not.toBe('PENDING');
      expect(migrated.attempts).toHaveLength(1);
      expect(migrated.attempts[0].at).toEqual(callDate);

      expect(await run('dispatch-templates')).toEqual({ added: 2 });
      await NotificationTemplateModel.updateOne({ triggerKey: 'JOB_NOBODY_AVAILABLE', channel: 'PUSH' }, { $set: { bodyTemplate: 'Changed by the office' } });
      expect(await run('dispatch-templates')).toEqual({ added: 0 });
      expect(await NotificationTemplateModel.findOne({ triggerKey: 'JOB_NOBODY_AVAILABLE', channel: 'PUSH' }).lean()).toMatchObject({ bodyTemplate: 'Changed by the office' });

      const started = (await getDispatchSettings()).enabledAt;
      await run('dispatch-start');
      expect((await getDispatchSettings()).enabledAt).toEqual(started);

      const open = await theirs('ACCEPTED', { scheduledDate: inDays(1), scheduledSlot: '10:00 AM - 12:00 PM' });
      expect(await run('visit-times')).toEqual({ jobs: 1, known: 1 });
      expect(await run('visit-times')).toEqual({ jobs: 0, known: 0 });
      const timed = await reload(open.id);
      expect(timed.slotEndAt!.getTime() - timed.slotStartAt!.getTime()).toBe(2 * 3_600_000);
    });
  });

  describe('a repeat visit', () => {
    const closed = (more: object = {}) => theirs('CLOSED', { completedAt: inDays(-1), closedAt: inDays(-1), bookingPrice: agreed, ...more });

    it('is free and goes to the same technician by default, without a bill or a payout', async () => {
      const company = await makeCompany('AC company');
      const job = await closed({ assigneeType: 'VENDOR', assigneeId: company.vendorId });
      const res = await reopen(job.id, {});
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ billing: 'NO_CHARGE', assigned: true, reopenCount: 1 });
      const id = res.body.data.newServiceRequest._id as string;
      const visit = await reload(id);
      expect(visit).toMatchObject({ isReopen: true, billing: 'NO_CHARGE', reopenAttempt: 1, status: 'ASSIGNED_TO_VENDOR', bookingPrice: expect.objectContaining({ total: 0 }) });
      expect(String(visit.assigneeId)).toBe(company.vendorId);
      expect(await reload(job.id)).toMatchObject({ status: 'REOPENED' });

      for (const to of ['ACCEPTED', 'EN_ROUTE', 'ARRIVED', 'WORK_STARTED']) expect((await office(id, { to, reason: 'Rang in' })).status).toBe(200);
      expect((await office(id, { to: 'COMPLETED', reason: 'Rang in', completion: { note: 'Fixed now' } })).status).toBe(200);
      // Nothing to pay, so it is closed at once.
      expect(await reload(id)).toMatchObject({ status: 'CLOSED' });
      expect(await InvoiceModel.countDocuments({ serviceRequestId: id })).toBe(0);
      expect(await VendorInvoiceModel.countDocuments({ serviceRequestId: id })).toBe(0);
      expect(await VendorPayoutModel.countDocuments({})).toBe(0);
      expect(await HappyCallModel.countDocuments({ serviceRequestId: id })).toBe(1);
    });

    it('goes to a different technician when the office says so', async () => {
      const other = await makeEmployee(world, 'Another one');
      const job = await closed();
      expect((await reopen(job.id, { technician: 'DIFFERENT' })).status).toBe(422);
      const res = await reopen(job.id, { technician: 'DIFFERENT', assigneeType: 'EMPLOYEE', assigneeId: other.employeeId });
      expect(res.status).toBe(201);
      expect(String((await reload(res.body.data.newServiceRequest._id)).assigneeId)).toBe(other.employeeId);
      // Only once.
      expect((await reopen(job.id, {})).status).toBe(409);
    });

    it('makes the visit without a technician when the office wants to choose later', async () => {
      const job = await closed();
      const res = await reopen(job.id, { technician: 'LATER' });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ assigned: false, note: 'The repeat visit is waiting to be assigned.' });
      const visit = await reload(res.body.data.newServiceRequest._id);
      expect(visit).toMatchObject({ isReopen: true, status: 'ASSIGNED_TO_BRANCH' });
      expect(visit.assigneeId).toBeFalsy();
      expect(await DispatchQueueModel.findOne({ serviceRequestId: visit._id }).lean()).toMatchObject({ status: 'WAITING', because: 'REOPENED' });
    });

    it('costs what the same booking costs today when the customer pays', async () => {
      const job = await closed();
      const res = await reopen(job.id, { billing: 'CHARGEABLE' });
      const visit = await reload(res.body.data.newServiceRequest._id);
      expect(visit.billing).toBe('CHARGEABLE');
      expect(visit.bookingPrice!.total).toBeGreaterThan(0);
      const { status } = await updateStatus(String(visit._id), 'ACCEPTED', payload(technician));
      expect(status).toBe('ACCEPTED');
    });

    it('waits for the queue when the same technician can no longer go, and says why', async () => {
      const gone = await makeEmployee(world, 'Gone', undefined, { active: false });
      const job = await closed({ assigneeId: gone.employeeId });
      const strict = await reopen(job.id, { technician: 'SAME' });
      expect(strict.status).toBe(409);
      expect(await reload(job.id)).toMatchObject({ status: 'CLOSED' });
      const res = await reopen(job.id, {});
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ assigned: false, note: expect.stringContaining('waiting to be assigned') });
      expect(await DispatchQueueModel.findOne({ serviceRequestId: res.body.data.newServiceRequest._id }).lean()).toMatchObject({ status: 'WAITING', because: 'REOPENED' });
    });

    it('follows the same rules for a customer’s request approved by the office', async () => {
      const pest = await makeEmployee(world, 'Pest person', termitePerson());
      const job = await closed();
      const asked = await reopen(job.id, { technician: 'DIFFERENT', assigneeType: 'EMPLOYEE', assigneeId: pest.employeeId, billing: 'CHARGEABLE' }, world.customerUser);
      expect(asked.status).toBe(201);
      // The customer only asks; who goes and who pays is not theirs to say.
      expect(await reload(job.id)).toMatchObject({ status: 'CLOSED' });
      const requestId = asked.body.data._id ?? asked.body.data.reopenRecord?._id;
      const approve = (body: object) => request(app).patch(`/api/v1/reopen-requests/${requestId}/approve`).set(world.admin.header).send(body);
      expect((await approve({ technician: 'DIFFERENT', assigneeType: 'EMPLOYEE', assigneeId: pest.employeeId })).status).toBe(409);
      const ok = await approve({});
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ billing: 'NO_CHARGE', assigned: true });
    });
  });
});
