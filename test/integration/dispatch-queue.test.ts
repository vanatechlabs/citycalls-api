import request from 'supertest';
import { createApp } from '../../src/app';
import { trigger } from '../../src/lib/notifications';
import { DispatchAttemptModel, DispatchQueueModel } from '../../src/modules/dispatch/dispatchQueue.model';
import { adoptMissedJobs, queueJob, runDispatchWorkerOnce } from '../../src/modules/dispatch/dispatchQueue.service';
import { DEFAULT_DISPATCH_SETTINGS, DispatchSettingsModel, getDispatchSettings, markDispatchEnabled } from '../../src/modules/dispatch/dispatchSettings';
import { AssignmentHistoryModel } from '../../src/modules/service-requests/assignmentHistory.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { createServiceRequest } from '../../src/modules/service-requests/serviceRequests.service';
import { connectTestReplicaSet, disconnectTestDb } from '../setup/testDb';
import { AC_PERSON, address, later, makeCompany, makeEmployee, makeJob, payload, setDispatch, setUpRealRules, setUpWorld, World } from '../setup/jobs';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));

// Jobs nobody assigned by hand in time are given out by themselves. Two
// servers, a crash in the middle and a quick dispatcher must never lose a job
// or give it out twice.

const app = createApp();

describe('Automatic assignment', () => {
  jest.setTimeout(120_000);
  let world: World;

  beforeAll(async () => { await connectTestReplicaSet(); await setUpRealRules(); await DispatchQueueModel.init(); });
  afterAll(disconnectTestDb);
  beforeEach(async () => { world = await setUpWorld(); await setDispatch(); (trigger as jest.Mock).mockClear(); });

  const reload = (id: string) => ServiceRequestModel.findById(id).lean().orFail();
  const entryOf = (id: string) => DispatchQueueModel.findOne({ serviceRequestId: id }).lean().orFail();
  const alerts = () => (trigger as jest.Mock).mock.calls.filter(([key]) => key === 'JOB_NOBODY_AVAILABLE');
  const post = (path: string, body: object = {}, by = world.admin) => request(app).post(`/api/v1/${path}`).set(by.header).send(body);

  it('waits ten minutes for the office, then picks the best person and writes it down', async () => {
    const free = await makeEmployee(world, 'Free');
    const busy = await makeEmployee(world, 'Has a job already');
    await makeJob(world, { status: 'ACCEPTED', assigneeType: 'EMPLOYEE', assigneeId: busy.employeeId });
    const job = await createServiceRequest({ serviceId: world.ac.id, customerId: world.customer.id, addressSnapshot: address, branchId: world.branch.id, source: 'CUSTOMER_APP' }, payload(world.admin));
    const entry = await entryOf(job.id);
    expect(entry).toMatchObject({ status: 'WAITING', because: 'NEW', attempts: 0 });
    expect(Math.round((entry.dueAt.getTime() - entry.waitingSince.getTime()) / 60_000)).toBe(10);

    expect(await runDispatchWorkerOnce({ now: later(9) })).toEqual({ tried: 0, assigned: 0 });
    expect(await runDispatchWorkerOnce({ now: later(11) })).toEqual({ tried: 1, assigned: 1 });

    const given = await reload(job.id);
    expect(given).toMatchObject({ status: 'ASSIGNED_TO_EMPLOYEE', assigneeType: 'EMPLOYEE' });
    expect(String(given.assigneeId)).toBe(free.employeeId);
    expect(await AssignmentHistoryModel.findOne({ serviceRequestId: job.id, action: 'ASSIGNED', toAssigneeType: 'EMPLOYEE' }).lean()).toMatchObject({ method: 'RULE_ENGINE', mode: 'AUTOMATIC' });
    expect(await DispatchAttemptModel.find({ serviceRequestId: job.id }).lean()).toEqual([expect.objectContaining({ attempt: 1, trigger: 'TIMER', result: 'ASSIGNED', eligible: 2 })]);
    expect(await entryOf(job.id)).toMatchObject({ status: 'DONE', closedBecause: 'ASSIGNED' });
    expect((trigger as jest.Mock).mock.calls.some(([key]) => key === 'SERVICE_REQUEST_ASSIGNED')).toBe(true);
  });

  it('gives a job to one person only when several servers work at once', async () => {
    await Promise.all(['A', 'B', 'C', 'D'].map((name) => makeEmployee(world, name)));
    const jobs = await Promise.all(Array.from({ length: 6 }, () => makeJob(world)));
    for (const job of jobs) await queueJob(job.id, 'NEW');
    const now = later(11);
    const rounds = await Promise.all(['server-1', 'server-2', 'server-3'].map((owner) => runDispatchWorkerOnce({ owner, now })));
    expect(rounds.reduce((sum, r) => sum + r.assigned, 0)).toBe(6);
    for (const job of jobs) {
      expect((await reload(job.id)).status).toBe('ASSIGNED_TO_EMPLOYEE');
      expect(await AssignmentHistoryModel.countDocuments({ serviceRequestId: job.id })).toBe(1);
      expect(await DispatchAttemptModel.countDocuments({ serviceRequestId: job.id, result: 'ASSIGNED' })).toBe(1);
    }
  });

  it('carries on after a restart: a try cut short is noted and taken over, a job never queued is found', async () => {
    const person = await makeEmployee(world, 'Ready');
    const cut = await makeJob(world);
    await queueJob(cut.id, 'NEW');
    const now = later(11);
    // The server died right after claiming the job.
    await DispatchQueueModel.updateOne({ serviceRequestId: cut._id }, { $set: { attempts: 1, lease: { owner: 'dead-server', until: later(1, now) } } });
    expect(await runDispatchWorkerOnce({ owner: 'new-server', now })).toEqual({ tried: 0, assigned: 0 });
    expect(await runDispatchWorkerOnce({ owner: 'new-server', now: later(2, now) })).toEqual({ tried: 1, assigned: 1 });
    expect((await DispatchAttemptModel.find({ serviceRequestId: cut._id }).sort({ attempt: 1 }).lean()).map((a) => a.result)).toEqual(['INTERRUPTED', 'ASSIGNED']);

    // Or between saving the job and queueing it.
    const missed = await makeJob(world);
    expect(await adoptMissedJobs()).toBe(1);
    expect(await adoptMissedJobs()).toBe(0);
    await runDispatchWorkerOnce({ now: later(11) });
    expect(String((await reload(missed.id)).assigneeId)).toBe(person.employeeId);
  });

  it('leaves a job alone once the office has given it to somebody', async () => {
    const chosen = await makeEmployee(world, 'Chosen by hand');
    await makeEmployee(world, 'Also free');
    const job = await makeJob(world);
    await queueJob(job.id, 'NEW');
    expect((await post(`service-requests/${job.id}/assign`, { assigneeType: 'EMPLOYEE', assigneeId: chosen.employeeId, method: 'MANUAL' }, world.manager)).status).toBe(200);
    expect(await entryOf(job.id)).toMatchObject({ status: 'DONE', closedBecause: 'ASSIGNED' });
    expect(await runDispatchWorkerOnce({ now: later(60) })).toEqual({ tried: 0, assigned: 0 });

    // And when both happen at the same moment, exactly one of them counts.
    for (let i = 0; i < 5; i++) {
      const race = await makeJob(world);
      await queueJob(race.id, 'NEW');
      const [byHand] = await Promise.all([
        post(`service-requests/${race.id}/assign`, { assigneeType: 'EMPLOYEE', assigneeId: chosen.employeeId, method: 'MANUAL' }, world.manager),
        runDispatchWorkerOnce({ now: later(11) }),
      ]);
      const lines = await AssignmentHistoryModel.find({ serviceRequestId: race._id, action: { $in: ['ASSIGNED', 'REASSIGNED'] } }).lean();
      expect(lines).toHaveLength(1);
      expect(lines[0].mode).toBe(byHand.status === 200 ? 'MANUAL' : 'AUTOMATIC');
      if (byHand.status !== 200) expect(byHand.status).toBe(409);
      expect(await reload(race.id)).toMatchObject({ status: 'ASSIGNED_TO_EMPLOYEE', assigneeId: lines[0].toAssigneeId });
      expect(await entryOf(race.id)).toMatchObject({ status: 'DONE' });
    }
  });

  it('keeps a job visible when nobody can go, tells the office once, and tries again', async () => {
    const job = await makeJob(world);
    await queueJob(job.id, 'NEW');
    const at = later(11);
    expect(await runDispatchWorkerOnce({ now: at })).toEqual({ tried: 1, assigned: 0 });
    expect(await reload(job.id)).toMatchObject({ status: 'ASSIGNED_TO_BRANCH' });
    const waiting = await entryOf(job.id);
    expect(waiting).toMatchObject({ status: 'WAITING', attempts: 1, lastReason: 'No employee or partner company is set up for this branch' });
    expect(waiting.dueAt.getTime()).toBe(later(5, at).getTime());
    const told = alerts().length;
    expect(told).toBeGreaterThan(0);

    const list = await request(app).get('/api/v1/dispatch/queue').set(world.manager.header);
    expect(list.body.data.items).toEqual([expect.objectContaining({ number: job.number, status: 'WAITING', attempts: 1, customerName: 'Test Customer', service: 'AC service', waitingBecause: 'New job' })]);
    expect((await request(app).get('/api/v1/dispatch/queue').set(world.otherManager.header)).body.data.items).toEqual([]);

    await runDispatchWorkerOnce({ now: later(6, at) });
    expect(alerts()).toHaveLength(told);

    const newcomer = await makeEmployee(world, 'Newcomer');
    expect(await runDispatchWorkerOnce({ now: later(12, at) })).toEqual({ tried: 1, assigned: 1 });
    expect(String((await reload(job.id)).assigneeId)).toBe(newcomer.employeeId);
  });

  it('gives up after the last try and leaves the job with the office until somebody restarts it', async () => {
    await setDispatch({ maxAttempts: 2, escalateAfterAttempts: 2 });
    const job = await makeJob(world);
    await queueJob(job.id, 'NEW');
    await runDispatchWorkerOnce({ now: later(11) });
    expect(alerts()).toHaveLength(0);
    await runDispatchWorkerOnce({ now: later(17) });
    expect(await entryOf(job.id)).toMatchObject({ status: 'EXHAUSTED', attempts: 2 });
    expect(alerts().length).toBeGreaterThan(0);
    expect(await runDispatchWorkerOnce({ now: later(500) })).toEqual({ tried: 0, assigned: 0 });
    expect((await request(app).get('/api/v1/dispatch/queue').set(world.admin.header)).body.data.summary).toMatchObject({ needsOffice: 1, waiting: 0 });

    await makeEmployee(world, 'Free again');
    expect((await post(`dispatch/jobs/${job.id}/resume`)).status).toBe(200);
    expect(await runDispatchWorkerOnce({ now: later(1) })).toEqual({ tried: 1, assigned: 1 });
  });

  it('never offers a job again to somebody who said no, or whose profile nobody has checked', async () => {
    const no = await makeEmployee(world, 'Says no');
    await makeEmployee(world, 'Unchecked', { ...AC_PERSON, confirmedAt: undefined });
    const job = await makeJob(world);
    await queueJob(job.id, 'NEW');
    await runDispatchWorkerOnce({ now: later(11) });
    expect(String((await reload(job.id)).assigneeId)).toBe(no.employeeId);

    const refused = await request(app).patch(`/api/v1/service-requests/${job.id}/status`).set(no.header).send({ toStatus: 'REASSIGNMENT_REQUIRED', reason: 'Too far' });
    expect(refused.status).toBe(200);
    expect(await entryOf(job.id)).toMatchObject({ status: 'WAITING', because: 'REJECTED', attempts: 0 });
    await runDispatchWorkerOnce({ now: later(11) });
    expect((await reload(job.id)).status).toBe('REASSIGNMENT_REQUIRED');
    expect((await entryOf(job.id)).lastReason).toMatch(/^Nobody is free and suitable: 1 (already said no|have a profile nobody has checked), 1 /);

    const yes = await makeEmployee(world, 'Says yes');
    await runDispatchWorkerOnce({ now: later(30) });
    expect(String((await reload(job.id)).assigneeId)).toBe(yes.employeeId);
  });

  it('never touches jobs from before it was switched on', async () => {
    await DispatchSettingsModel.deleteMany({});
    await makeEmployee(world, 'Free');
    const old = await makeJob(world);
    // Before the update nothing is queued at all.
    expect(await queueJob(old.id, 'NEW')).toBeNull();
    await markDispatchEnabled(later(1));
    await DispatchSettingsModel.updateOne({}, { $set: { 'workingHours.enabled': false } });
    expect(await adoptMissedJobs()).toBe(0);
    expect(await runDispatchWorkerOnce({ now: later(100) })).toEqual({ tried: 0, assigned: 0 });
    expect(await reload(old.id)).toMatchObject({ status: 'ASSIGNED_TO_BRANCH' });
    // The office sees that such jobs exist, and can ask for one of them.
    const list = await request(app).get('/api/v1/dispatch/queue').set(world.admin.header);
    expect(list.body.data).toMatchObject({ items: [], summary: { byHand: 1 } });
    const run = await post(`dispatch/jobs/${old.id}/run`);
    expect(run.body.data).toMatchObject({ assigned: true });
    expect(await DispatchAttemptModel.findOne({ serviceRequestId: old._id }).lean()).toMatchObject({ trigger: 'RUN_NOW', result: 'ASSIGNED' });
  });

  it('works only in the hours that are set, and follows the exceptions per category', async () => {
    await makeEmployee(world, 'Free');
    await setDispatch({ workingHours: { enabled: true, start: '08:00', end: '21:00', days: [] } });
    const job = await makeJob(world);
    await queueJob(job.id, 'NEW');
    await DispatchQueueModel.updateMany({}, { $set: { dueAt: new Date('2027-01-04T00:00:00+05:30') } });
    expect(await runDispatchWorkerOnce({ now: new Date('2027-01-04T07:59:00+05:30') })).toEqual({ tried: 0, assigned: 0 });
    expect(await runDispatchWorkerOnce({ now: new Date('2027-01-04T08:00:00+05:30') })).toEqual({ tried: 1, assigned: 1 });

    await setDispatch({ serviceOverrides: [{ businessCategory: 'HOME_APPLIANCES', mode: 'MANUAL' }, { serviceId: world.termite.id, delayMinutes: 45 }] });
    const byHand = await makeJob(world);
    expect(await queueJob(byHand.id, 'NEW')).toMatchObject({ status: 'DONE', closedBecause: 'BY_HAND' });
    const slow = await makeJob(world, { serviceId: world.termite._id });
    const entry = await queueJob(slow.id, 'NEW');
    expect(Math.round((entry!.dueAt.getTime() - entry!.waitingSince.getTime()) / 60_000)).toBe(45);
  });

  it('can be paused for one job, and shows what happened', async () => {
    await makeEmployee(world, 'Free');
    const job = await makeJob(world);
    await queueJob(job.id, 'NEW');
    expect((await post(`dispatch/jobs/${job.id}/pause`, {}, world.otherManager)).status).toBe(404);
    expect((await post(`dispatch/jobs/${job.id}/pause`, {}, world.manager)).status).toBe(200);
    expect(await runDispatchWorkerOnce({ now: later(60) })).toEqual({ tried: 0, assigned: 0 });
    expect((await post(`dispatch/jobs/${job.id}/run`, {}, world.manager)).body.data).toMatchObject({ assigned: true });
    const tries = await request(app).get(`/api/v1/dispatch/attempts?serviceRequestId=${job.id}`).set(world.manager.header);
    expect(tries.body.data).toEqual([expect.objectContaining({ trigger: 'RUN_NOW', result: 'ASSIGNED', assigneeName: 'Free' })]);
    expect((await post(`dispatch/jobs/${job.id}/resume`, {}, world.manager)).status).toBe(409);
    const company = await makeCompany('Partner');
    expect((await post(`dispatch/jobs/${job.id}/run`, {}, company.owner)).status).toBe(403);
  });

  it('saves the settings for those who may, without overwriting somebody else’s change', async () => {
    const { version: _version, ...values } = DEFAULT_DISPATCH_SETTINGS;
    const put = (body: object, by = world.admin) => request(app).put('/api/v1/dispatch/settings').set(by.header).send(body);
    expect((await request(app).get('/api/v1/dispatch/settings').set(world.manager.header)).status).toBe(403);
    const seen = await request(app).get('/api/v1/dispatch/settings').set(world.admin.header);
    expect(seen.body.data).toMatchObject({ mode: 'HYBRID', delayMinutes: 10, version: 1, acceptMinutes: expect.any(Number) });
    expect(seen.body.data.enabledAt).toBeUndefined();

    const job = await makeJob(world);
    await queueJob(job.id, 'NEW');
    const saved = await put({ ...values, delayMinutes: 25, workingHours: { ...values.workingHours, enabled: false }, version: 1 });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ delayMinutes: 25, version: 2, updatedByName: 'SUPER_ADMIN person' });
    // A job that is waiting now follows the new time.
    const entry = await entryOf(job.id);
    expect(Math.round((entry.dueAt.getTime() - entry.waitingSince.getTime()) / 60_000)).toBe(25);

    expect((await put({ ...values, delayMinutes: 5, version: 1 })).status).toBe(409);
    expect((await put({ ...values, retryMinutes: 0, version: 2 })).status).toBe(422);
    expect((await put({ ...values, workingHours: { enabled: true, start: '21:00', end: '08:00', days: [] }, version: 2 })).status).toBe(422);
    expect((await getDispatchSettings()).delayMinutes).toBe(25);
  });
});
