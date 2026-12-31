import request from 'supertest';
import { createApp } from '../../src/app';
import { trigger } from '../../src/lib/notifications';
import { workspaceMigrations } from '../../src/migrations/workspace.migrations';
import { autoConvertCall, convertCall, followJobStatus } from '../../src/modules/customer-profiles/callBridge.service';
import { CancellationRequestModel } from '../../src/modules/customer-profiles/cancellationRequest.model';
import { CityCallsCustomerModel } from '../../src/modules/customer-profiles/customerProfile.model';
import { contactFromRegistration, syncCustomerSafely } from '../../src/modules/customer-profiles/customerProfile.sync';
import { MasterModel } from '../../src/modules/config/master.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { DispatchQueueModel } from '../../src/modules/dispatch/dispatchQueue.model';
import { HappyCallModel } from '../../src/modules/follow-up/happyCalls.model';
import { RegistrationModel } from '../../src/modules/registrations/registration.model';
import { createHelpNowRegistration, createRegistration, createWebsiteRegistration, updateRegistration } from '../../src/modules/registrations/registrations.service';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { indiaDay } from '../../src/lib/indiaDate';
import { inDays, makeEmployee, makeJob, payload, PINCODE, setDispatch, setUpRealRules, setUpWorld, World } from '../setup/jobs';
import { signedIn } from '../setup/partners';
import { connectTestReplicaSet, disconnectTestDb } from '../setup/testDb';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));

// Customer Section → All Customers: one list for website calls and jobs, and
// everything staff do from it.

const app = createApp();
const API = '/api/v1';
type Person = { header: Record<string, string> };
type Row = { key: string; number: string; source: string; sourceLabel: string; status: string; statusGroup: string; actions: string[]; customer: { code?: string }; [k: string]: unknown };

let n = 0;
const details = (more: object = {}) => ({
  fullName: 'Asha Verma', email: 'asha@example.test', phone: '9811100001', address: '7 Sample Road', pincode: PINCODE, city: 'Noida', state: 'Uttar Pradesh',
  serviceName: 'AC Repair', issues: ['Not cooling'], issueDescription: 'Warm air only', photos: [], ...more,
});
const makeCall = async (more: Record<string, unknown> = {}) => {
  const call = await RegistrationModel.create({
    ...details(), registrationNo: `CC-T${++n}`, source: 'WEBSITE', status: 'NEW', statusHistory: [{ to: 'NEW', by: { name: 'Website' }, at: new Date() }],
    createdBy: { name: 'Website' }, updatedBy: { name: 'Website' }, ...more,
  });
  await syncCustomerSafely({ ...contactFromRegistration(call), isNew: true });
  return call;
};
const eventually = async (check: () => Promise<void>) => {
  for (let i = 0; ; i++) {
    try { return await check(); } catch (error) { if (i >= 60) throw error; await new Promise((r) => { setTimeout(r, 50); }); }
  }
};

describe('Customer workspace', () => {
  jest.setTimeout(180_000);
  let world: World;

  beforeAll(async () => { await connectTestReplicaSet(); await setUpRealRules(); await Promise.all([ServiceRequestModel.init(), RegistrationModel.init(), CustomerModel.init(), CityCallsCustomerModel.init(), CancellationRequestModel.init()]); });
  afterAll(disconnectTestDb);
  beforeEach(async () => { world = await setUpWorld(); await setDispatch(); (trigger as jest.Mock).mockClear(); });

  const get = (path: string, by: Person = world.admin, query: object = {}) => request(app).get(`${API}${path}`).set(by.header).query(query);
  const post = (path: string, body: object, by: Person = world.admin) => request(app).post(`${API}${path}`).set(by.header).send(body);
  const list = async (query: object = {}, by: Person = world.admin) => {
    const res = await get('/customer-profiles/requests', by, query);
    expect(res.status).toBe(200);
    return { rows: res.body.data as Row[], total: res.body.meta.total as number };
  };
  const convert = (id: string, by: Person = world.admin, more: object = {}) => post(`/customer-profiles/requests/registration/${id}/convert`, { serviceId: world.ac.id, ...more }, by);

  describe('turning a call into a job', () => {
    it('keeps where the customer came from and links both ways', async () => {
      const call = await makeCall();
      const res = await convert(call.id);
      expect(res.status).toBe(201);
      const job = await ServiceRequestModel.findOne({ registrationId: call._id }).orFail();
      expect(job).toMatchObject({ source: 'WEBSITE', addressSnapshot: expect.objectContaining({ line1: '7 Sample Road', pinCode: PINCODE }) });
      expect(String(job.branchId)).toBe(world.branch.id);
      expect(job.notes).toContain('Warm air only');
      const saved = await RegistrationModel.findById(call.id).orFail();
      expect(String(saved.serviceRequestId)).toBe(job.id);
      expect(String(saved.catalogServiceId)).toBe(world.ac.id);
      expect((await CustomerModel.findById(job.customerId).orFail()).name).toBe('Asha Verma');
    });

    it('gives the same job when done twice', async () => {
      const call = await makeCall();
      const first = await convert(call.id);
      const again = await convert(call.id);
      expect([first.status, again.status]).toEqual([201, 200]);
      expect(again.body.data._id).toBe(first.body.data._id);
      expect(await ServiceRequestModel.countDocuments()).toBe(1);
    });

    it('gives one job when several people do it at the same moment', async () => {
      for (let round = 0; round < 3; round++) {
        const call = await makeCall({ phone: `981110010${round}` });
        const results = await Promise.all([1, 2, 3, 4].map(() => convert(call.id)));
        expect(results.map((r) => r.status).filter((s) => s === 201)).toHaveLength(1);
        expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
        expect(new Set(results.map((r) => r.body.data._id)).size).toBe(1);
        expect(await ServiceRequestModel.countDocuments({ registrationId: call._id })).toBe(1);
        expect(await CustomerModel.countDocuments({ mobileKeys: call.phone })).toBe(1);
      }
    });

    it('uses the app customer with the same mobile, however it was typed', async () => {
      const existing = await CustomerModel.create({ name: 'Asha V', contacts: [{ mobile: '+91 98111 00001', isPrimary: true }] });
      const res = await convert((await makeCall()).id);
      expect(res.body.data.customerId).toBe(existing.id);
    });

    it('suggests the service chosen last time for the same words', async () => {
      await convert((await makeCall({ serviceName: 'Cooling thing' })).id);
      const next = await makeCall({ serviceName: 'Cooling thing', phone: '9811100002' });
      const res = await get(`/customer-profiles/requests/registration/${next.id}/convert`);
      expect(res.body.data.suggestion).toMatchObject({ serviceId: world.ac.id, from: 'REMEMBERED' });
    });

    it('happens by itself only once the office switched that on', async () => {
      await convert((await makeCall()).id);
      const next = await makeCall({ phone: '9811100003' });
      expect(await autoConvertCall(next.id)).toBeNull();
      expect((await request(app).put(`${API}/customer-profiles/requests/settings`).set(world.admin.header).send({ autoConvert: true })).status).toBe(200);
      expect(await autoConvertCall(next.id)).toMatchObject({ source: 'WEBSITE' });
    });

    it('refuses a finished call and one of another branch', async () => {
      expect((await convert((await makeCall({ status: 'CANCELLED' })).id)).status).toBe(409);
      const call = await makeCall({ callOwner: { type: 'BRANCH', refId: world.branch._id, name: 'Noida' } });
      expect((await convert(call.id, world.otherManager)).status).toBe(404);
      expect((await convert(call.id, world.manager)).status).toBe(201);
    });
  });

  describe('the call follows its job', () => {
    const callOf = (id: string) => RegistrationModel.findById(id).lean().orFail();

    it('on every step, whichever way the step is taken', async () => {
      const call = await makeCall();
      const id = (await convert(call.id)).body.data._id as string;
      const technician = await makeEmployee(world, 'Ravi');
      expect((await post(`/service-requests/${id}/assign`, { assigneeType: 'EMPLOYEE', assigneeId: technician.employeeId, method: 'MANUAL' })).status).toBe(200);
      await eventually(async () => { expect((await callOf(call.id)).status).toBe('ACTIVE'); });

      const step = (to: string) => request(app).patch(`${API}/service-requests/${id}/office-status`).set(world.admin.header).send({ to, reason: 'Rang in' });
      expect((await step('ACCEPTED')).status).toBe(200);
      expect((await step('EN_ROUTE')).status).toBe(200);
      expect((await post(`/service-requests/${id}/cancel`, { reason: 'Customer asked' })).status).toBe(200);
      await eventually(async () => {
        const after = await callOf(call.id);
        expect(after.status).toBe('CANCELLED');
        expect(after.statusHistory.at(-1)).toMatchObject({ to: 'CANCELLED', viaJob: true });
      });
    });

    it('maps waiting, parts and done, and writes each move once', async () => {
      const call = await makeCall();
      const id = (await convert(call.id)).body.data._id as string;
      for (const [status, expected] of [['PARTS_PENDING', { status: 'PENDING', partPending: true }], ['WORK_IN_PROGRESS', { status: 'ACTIVE' }], ['CLOSED', { status: 'CLOSED' }]] as const) {
        await ServiceRequestModel.updateOne({ _id: id }, { status });
        await Promise.all([followJobStatus(id), followJobStatus(id), followJobStatus(id)]);
        expect(await callOf(call.id)).toMatchObject(expected);
      }
      const moves = (await callOf(call.id)).statusHistory.map((h) => h.to);
      expect(moves.slice(-3)).toEqual(['PENDING', 'ACTIVE', 'CLOSED']);
      expect(moves.filter((m) => m === 'CLOSED')).toHaveLength(1);
    });

    it('cannot be moved or deleted on its own any more', async () => {
      const call = await makeCall();
      await convert(call.id);
      const moved = await post(`/registrations/${call.id}/transition`, { status: 'PENDING', note: 'x' });
      expect(moved.status).toBe(409);
      expect(moved.body.errors[0].code).toBe('CALL_FOLLOWS_JOB');
      expect((await request(app).delete(`${API}/registrations/${call.id}`).set(world.admin.header)).status).toBe(409);
    });
  });

  describe('the merged list', () => {
    it('pages over both kinds without gaps, repeats or wrong totals', async () => {
      for (let i = 0; i < 7; i++) {
        const createdAt = new Date(Date.now() - i * 60_000);
        await makeCall({ phone: `98222000${10 + i}`, createdAt });
        await makeJob(world, { createdAt: new Date(createdAt.getTime() - 30_000) });
      }
      const seen: Row[] = [];
      for (let page = 1; page <= 3; page++) {
        const { rows, total } = await list({ page, limit: 5 });
        expect(total).toBe(14);
        seen.push(...rows);
      }
      expect(new Set(seen.map((r) => r.key)).size).toBe(14);
      expect(seen.map((r) => r.key.split(':')[0])).toEqual(Array.from({ length: 14 }, (_, i) => (i % 2 ? 'job' : 'registration')));
    });

    it('shows a converted call once, as its job, also when asked for by the old key or number', async () => {
      const call = await makeCall();
      await convert(call.id);
      const { rows, total } = await list();
      expect(total).toBe(1);
      expect(rows[0]).toMatchObject({ kind: 'job', source: 'WEBSITE', call: { number: call.registrationNo } });
      expect((await list({ q: call.registrationNo })).total).toBe(1);
      expect((await get(`/customer-profiles/requests/registration:${call.id}`)).body.data.key).toBe(rows[0].key);
    });

    it('finds both kinds by name, mobile, number and address', async () => {
      await makeCall();
      const customer = await CustomerModel.create({ name: 'Asha Verma', contacts: [{ mobile: '9811100001', isPrimary: true }] });
      const job = await makeJob(world, { customerId: customer._id, addressSnapshot: { line1: '7 Sample Road', city: 'Noida', state: 'Uttar Pradesh', pinCode: PINCODE, country: 'India' } });
      await makeJob(world);
      for (const q of ['asha', '9811100001', '+91 98111 00001', 'Sample Road']) expect([q, (await list({ q })).total]).toEqual([q, 2]);
      expect((await list({ q: job.number })).rows.map((r) => r.number)).toEqual([job.number]);
      expect((await list({ q: '.*' })).total).toBe(0);
    });

    it('filters by source, group, assigned, category and day, and the counts agree', async () => {
      const technician = await makeEmployee(world, 'Ravi');
      await makeCall({ preferredDate: new Date() });
      await makeCall({ source: 'ADMIN', phone: '9811100005', serviceName: 'Termite control', serviceCategory: 'Pest Control' });
      await makeJob(world, { status: 'ASSIGNED_TO_EMPLOYEE', assigneeType: 'EMPLOYEE', assigneeId: technician.employeeId });
      await makeJob(world, { status: 'PAYMENT_PENDING', assigneeType: 'EMPLOYEE', assigneeId: technician.employeeId, serviceId: world.termite._id });
      const total = async (query: object) => (await list(query)).total;
      expect(await total({ source: 'WEBSITE' })).toBe(1);
      expect(await total({ source: 'CRM' })).toBe(1);
      expect(await total({ source: 'MOBILE_APP' })).toBe(2);
      expect(await total({ status: 'UNASSIGNED' })).toBe(2);
      expect(await total({ assigned: 'yes' })).toBe(2);
      expect(await total({ assigned: 'no' })).toBe(2);
      expect(await total({ businessCategory: 'PEST_CONTROL' })).toBe(2);
      const today = indiaDay(new Date());
      expect(await total({ from: today, to: today })).toBe(4);
      const counts = (await get('/customer-profiles/requests/summary')).body.data as Record<string, number>;
      expect(counts).toMatchObject({ ALL: 4, UNASSIGNED: 2, TODAY: 1, COMPLETED: 1, PAYMENT_DUE: 1, CANCELLATION_REQUESTS: 0 });
      for (const view of Object.keys(counts).filter((v) => v !== 'ALL')) expect([view, await total({ view })]).toEqual([view, counts[view]]);
    });

    it('offers Assign when nobody has it, Reassign and Track when somebody has, and says when it assigns itself', async () => {
      const technician = await makeEmployee(world, 'Ravi');
      const call = await makeCall();
      const open = await makeJob(world);
      const dueAt = new Date(Date.now() + 360_000);
      await DispatchQueueModel.create({ serviceRequestId: open._id, status: 'WAITING', because: 'NEW', waitingSince: new Date(), dueAt });
      const given = await makeJob(world, { status: 'ASSIGNED_TO_EMPLOYEE', assigneeType: 'EMPLOYEE', assigneeId: technician.employeeId });
      const row = async (key: string, by?: Person) => (await get(`/customer-profiles/requests/${key}`, by)).body.data as Row;
      expect((await row(`registration:${call.id}`)).actions).toEqual(expect.arrayContaining(['ASSIGN', 'CONVERT']));
      const waiting = await row(`job:${open.id}`);
      expect(waiting.actions).toContain('ASSIGN');
      expect(waiting.actions).not.toContain('TRACK');
      expect(waiting.autoAssignAt).toBe(dueAt.toISOString());
      const busy = await row(`job:${given.id}`);
      expect(busy.actions).toEqual(expect.arrayContaining(['REASSIGN', 'TRACK', 'CHANGE_STATUS', 'RESCHEDULE']));
      expect(busy.actions).not.toContain('ASSIGN');
      expect(busy.officeSteps).toEqual(['ACCEPTED']);
      expect(busy.assignee).toMatchObject({ name: 'Ravi' });
      const accountant = await signedIn('ACCOUNTANT', { branchId: world.branch.id });
      const seen = await row(`job:${given.id}`, accountant);
      expect(seen.actions).not.toContain('CHANGE_STATUS');
      expect(seen.actions).not.toContain('REASSIGN');
      expect(seen.actions).not.toContain('RESCHEDULE');
    });

    it('keeps other branches, customers and technicians out', async () => {
      const mine = await makeJob(world);
      const theirs = await makeJob(world, { branchId: world.otherBranch._id });
      await makeCall({ callOwner: { type: 'BRANCH', refId: world.otherBranch._id, name: 'Pune' } });
      expect((await list({}, world.manager)).rows.map((r) => r.key)).toEqual([`job:${mine.id}`]);
      expect((await get(`/customer-profiles/requests/job:${theirs.id}`, world.manager)).status).toBe(404);
      const technician = await makeEmployee(world, 'Ravi');
      expect((await get('/customer-profiles/requests', world.customerUser)).status).toBe(403);
      expect((await get('/customer-profiles/requests', technician)).status).toBe(403);
      const profile = await makeCall();
      expect((await request(app).patch(`${API}/customer-profiles/${profile.phone}/status`).set(world.customerUser.header).send({ status: 'ACTIVE', note: 'x' })).status).toBe(403);
    });
  });

  describe('customers', () => {
    it('shows app customers too, and joins them by mobile only', async () => {
      await makeCall();
      await CustomerModel.collection.insertMany([
        { name: 'Asha Verma', email: 'asha@example.test', contacts: [{ mobile: '+91-9811100001', isPrimary: true }], createdAt: new Date() },
        { name: 'Asha Verma', email: 'asha@example.test', contacts: [{ mobile: '9811100077', isPrimary: true }], addresses: [{ line1: '7 Sample Road', city: 'Noida', state: 'Uttar Pradesh', pinCode: PINCODE }], createdAt: new Date() },
      ] as never[]);
      for (let run = 0; run < 2; run++) for (const migration of workspaceMigrations) await migration.up();
      const res = await get('/customer-profiles', world.admin, { q: 'Asha' });
      const byPhone = Object.fromEntries((res.body.data as { phone: string; sources: string[] }[]).map((c) => [c.phone, c.sources]));
      expect(Object.keys(byPhone).sort()).toEqual(['9811100001', '9811100077']);
      expect(byPhone['9811100001']).toEqual(expect.arrayContaining(['WEBSITE', 'CRM']));
      expect((await get('/customer-profiles', world.admin, { source: 'WEBSITE' })).body.data).toHaveLength(1);

      // Alike, but another mobile: only suggested, still two people.
      const maybe = await get('/customers/duplicates', world.admin, { for: '9811100001' });
      expect(maybe.status).toBe(200);
      expect(JSON.stringify(maybe.body.data)).toContain('9811100077');
      expect(await CityCallsCustomerModel.countDocuments({ name: 'Asha Verma' })).toBe(2);
    });

    it('lists each customer with their newest request and what may be done to it, only inside the own branch', async () => {
      const technician = await makeEmployee(world, 'Ravi');
      const call = await makeCall();
      const theirs = await makeCall({ phone: '9811100055', callOwner: { type: 'BRANCH', refId: world.otherBranch._id, name: 'Pune' } });
      const latest = async (by: Person = world.admin) => {
        const res = await get('/customer-profiles', by);
        expect(res.status).toBe(200);
        return Object.fromEntries((res.body.data as { phone: string; request: Row | null }[]).map((c) => [c.phone, c.request]));
      };
      const before = await latest();
      expect(before[call.phone!]).toMatchObject({ key: `registration:${call.id}`, actions: expect.arrayContaining(['ASSIGN']) });
      expect(before[theirs.phone!]).toMatchObject({ key: `registration:${theirs.id}` });
      expect((await latest(world.manager))[theirs.phone!] ?? null).toBeNull();

      const jobId = (await convert(call.id)).body.data._id as string;
      await ServiceRequestModel.updateOne({ _id: jobId }, { status: 'ASSIGNED_TO_EMPLOYEE', assigneeType: 'EMPLOYEE', assigneeId: technician.employeeId });
      await eventually(async () => {
        const row = (await latest())[call.phone!];
        expect(row).toMatchObject({ key: `job:${jobId}`, assignee: expect.objectContaining({ name: 'Ravi' }) });
        expect(row!.actions).toEqual(expect.arrayContaining(['REASSIGN', 'TRACK']));
      });
    });

    it('answers an id that cannot be one as not found, not as a server fault', async () => {
      const res = await get('/service-requests/not-an-id');
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    });
  });

  describe('timeline and notes', () => {
    it('tells the whole story, newest first, in pages', async () => {
      const call = await makeCall();
      const id = (await convert(call.id)).body.data._id as string;
      const technician = await makeEmployee(world, 'Ravi');
      await post(`/service-requests/${id}/assign`, { assigneeType: 'EMPLOYEE', assigneeId: technician.employeeId, method: 'MANUAL', reason: 'Lives nearby' });
      expect((await post(`/customer-profiles/${call.phone}/notes`, { note: 'Prefers mornings', requestKey: `job:${id}` })).status).toBe(201);
      await post(`/service-requests/${id}/cancel`, { reason: 'Moved house' });
      type Event = { id: string; at: string; type: string; title: string; detail?: string; actor: { name: string } };
      let all: Event[] = [];
      await eventually(async () => {
        all = (await get(`/customer-profiles/${call.phone}/timeline`)).body.data;
        expect(all.map((e) => e.type)).toEqual(expect.arrayContaining(['BOOKING', 'ASSIGNMENT', 'NOTE', 'CANCELLATION']));
      });
      expect(all.map((e) => e.at)).toEqual([...all.map((e) => e.at)].sort().reverse());
      expect(all.find((e) => e.type === 'ASSIGNMENT')).toMatchObject({ title: 'Given to Ravi', detail: 'Lives nearby', actor: { name: 'SUPER_ADMIN person' } });
      expect(all.find((e) => e.type === 'NOTE')).toMatchObject({ detail: 'Prefers mornings' });
      expect(all.find((e) => e.type === 'CANCELLATION')).toMatchObject({ detail: 'Moved house' });

      const paged: Event[] = [];
      for (let before: string | undefined, i = 0; i < 20; i++) {
        const page = (await get(`/customer-profiles/${call.phone}/timeline`, world.admin, { limit: 2, ...(before ? { before } : {}) })).body.data as Event[];
        if (!page.length) break;
        paged.push(...page);
        before = page.at(-1)!.at;
      }
      expect(paged.map((e) => e.id)).toEqual(all.map((e) => e.id));
      // The customer's own view of the job never shows the office's note.
      const log = await get(`/service-requests/${id}/activity-log`);
      expect(JSON.stringify(log.body.data)).not.toContain('Prefers mornings');
    });
  });

  describe('cancellation requests', () => {
    const ask = (id: string, by: Person) => post(`/service-requests/${id}/cancellation-request`, { reason: 'Going away' }, by);
    const decide = (id: string, decision: string, by: Person = world.admin) => post(`/service-requests/${id}/cancellation-request/decision`, { decision, note: 'Spoke to them' }, by);

    it('is asked by the customer and answered by the office once', async () => {
      const job = await makeJob(world);
      expect((await ask(job.id, world.customerUser)).status).toBe(201);
      expect((await ask(job.id, world.customerUser)).status).toBe(200);
      expect((await list({ view: 'CANCELLATION_REQUESTS' })).rows[0].actions).toContain('DECIDE_CANCELLATION');
      expect((await decide(job.id, 'APPROVE', world.customerUser)).status).toBe(403);
      expect((await decide(job.id, 'APPROVE', world.otherManager)).status).toBeGreaterThanOrEqual(403);
      const answers = await Promise.all([decide(job.id, 'APPROVE'), decide(job.id, 'APPROVE', world.manager)]);
      expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await decide(job.id, 'APPROVE')).status).toBe(409);
      expect((await ServiceRequestModel.findById(job.id).orFail()).status).toBe('CANCELLED');
    });

    it('leaves the job alone when turned down, and refuses strangers and finished work', async () => {
      const job = await makeJob(world);
      const stranger = await signedIn('CUSTOMER');
      expect((await ask(job.id, stranger)).status).toBeGreaterThanOrEqual(403);
      await ask(job.id, world.customerUser);
      expect((await decide(job.id, 'REJECT')).status).toBe(200);
      expect((await ServiceRequestModel.findById(job.id).orFail()).status).toBe('ASSIGNED_TO_BRANCH');
      expect((await ask((await makeJob(world, { status: 'CLOSED' })).id, world.customerUser)).status).toBe(409);
    });

    it('is settled when the job is cancelled directly', async () => {
      const job = await makeJob(world);
      await ask(job.id, world.customerUser);
      await post(`/service-requests/${job.id}/cancel`, { reason: 'Office' });
      await eventually(async () => { expect(await CancellationRequestModel.countDocuments({ status: 'PENDING' })).toBe(0); });
    });
  });

  it('never holds a finished job open for its happy call, but lists the call', async () => {
    const job = await makeJob(world, { status: 'CLOSED', closedAt: new Date(), completedAt: new Date() });
    await HappyCallModel.create({ serviceRequestId: job._id, status: 'PENDING', outcomeStatus: 'PENDING' });
    const [row] = (await list({ view: 'HAPPY_CALLS_DUE' })).rows;
    expect(row).toMatchObject({ statusGroup: 'COMPLETED', happyCall: { status: 'PENDING' } });
    expect(row.actions).toEqual(expect.arrayContaining(['HAPPY_CALL', 'REOPEN']));
  });

  describe('visit times of website and phone calls', () => {
    const SLOT = '10:00 AM - 12:00 PM';
    const date = inDays(3);
    const visit = (more: object = {}) => details({ preferredDate: date, timeSlot: SLOT, ...more }) as Record<string, unknown>;
    const website = (more: object = {}) => createWebsiteRegistration({ ...visit(more), serviceSlug: 'ac-repair', serviceName: 'AC Repair' });
    const office = (more: object = {}) => createRegistration(visit(more), { name: 'Office' });
    const slot = (capacity: number) => MasterModel.create({ masterType: 'APPOINTMENT_SLOT', key: 'S10', label: SLOT, active: true, meta: { startTime: '10:00', endTime: '12:00', capacity } });
    const full = { errors: [expect.objectContaining({ code: 'SLOT_FULL' })], message: expect.stringContaining('fully booked') };

    it('promises the last place once when the website and the office book together, and loses no website booking', async () => {
      await slot(1);
      for (let round = 0; round < 3; round++) {
        await RegistrationModel.deleteMany({});
        const [web, phone] = await Promise.allSettled([website({ phone: '9811100021' }), office({ phone: '9811100022' })]);
        expect(web.status).toBe('fulfilled');
        if (phone.status === 'rejected') expect(phone.reason).toMatchObject(full);
        const promised = await RegistrationModel.countDocuments({ timeToConfirm: { $ne: true } });
        expect(promised).toBe(1);
      }
      expect(await CityCallsCustomerModel.countDocuments()).toBeGreaterThan(0);
    });

    it('never refuses what the website sends today: old times, full, past, closed, or no time at all', async () => {
      await slot(1);
      await office();
      const { serviceName, ...form } = details({ photos: undefined }); // the public form has no photos field
      let visitor = 0; // each booking from another address, the form is limited per address
      const sent = async (more: object) => {
        const res = await request(app).post(`${API}/public/registrations`).set('X-Forwarded-For', `10.0.0.${++visitor}`).send({ ...form, serviceSlug: 'ac-repair', serviceName, ...more });
        expect(res.status).toBe(201);
        const saved = await RegistrationModel.findOne({ source: 'WEBSITE' }).sort({ _id: -1 }).orFail();
        await RegistrationModel.deleteOne({ _id: saved._id });
        return { slot: saved.timeSlot, toConfirm: !!saved.timeToConfirm };
      };
      const day = indiaDay(date);
      // The fixed list of the live booking form; none of these is in the office's list here.
      for (const timeSlot of ['09:00 AM - 11:00 AM', '11:00 AM - 01:00 PM', '01:00 PM - 03:00 PM', '03:00 PM - 05:00 PM', '05:00 PM - 07:00 PM', '07:00 PM - 09:00 PM', '02:30 PM']) {
        expect(await sent({ preferredDate: day, timeSlot })).toEqual({ slot: timeSlot, toConfirm: true });
      }
      expect(await sent({ preferredDate: day, timeSlot: SLOT })).toEqual({ slot: SLOT, toConfirm: true }); // full
      expect(await sent({ preferredDate: indiaDay(inDays(-1)), timeSlot: SLOT })).toEqual({ slot: SLOT, toConfirm: true });
      expect(await sent({ preferredDate: indiaDay(inDays(4)), timeSlot: SLOT })).toEqual({ slot: SLOT, toConfirm: false }); // free, so promised
      expect(await sent({ preferredDate: day })).toEqual({ slot: undefined, toConfirm: false });
      expect(await sent({})).toEqual({ slot: undefined, toConfirm: false });
    });

    it('shows the office that a time is still to be agreed, until they set one', async () => {
      await slot(1);
      const { registrationNo } = await website({ timeSlot: '08:30 PM' });
      const call = await RegistrationModel.findOne({ registrationNo }).orFail();
      const row = async () => (await get(`/customer-profiles/requests/registration:${call.id}`)).body.data.scheduled;
      expect(await row()).toMatchObject({ slot: '08:30 PM', toConfirm: true });
      await updateRegistration(call.id, { preferredDate: date, timeSlot: SLOT }, { name: 'Office' });
      expect((await row()).toConfirm).toBeUndefined();
    });

    it('lets a call be edited when its time is full or gone, but checks a new time', async () => {
      const master = await slot(1);
      const call = await office();
      await RegistrationModel.create({ ...call.toObject(), _id: undefined, registrationNo: 'CC-X1', phone: '9811100023' });
      const same = { fullName: 'Asha V', preferredDate: indiaDay(date), timeSlot: '10:00 am – 12:00 pm' };
      await expect(updateRegistration(call.id, same, { name: 'Office' })).resolves.toMatchObject({ fullName: 'Asha V' });
      const other = await office({ preferredDate: inDays(4), phone: '9811100024' });
      await expect(updateRegistration(other.id, { preferredDate: date }, { name: 'Office' })).rejects.toMatchObject(full);
      await MasterModel.deleteOne({ _id: master._id });
      await expect(updateRegistration(call.id, { ...same, fullName: 'Asha' }, { name: 'Office' })).resolves.toMatchObject({ fullName: 'Asha' });
    });

    it('keeps an enquiry with a time the office does not list, and Help Now’s own times', async () => {
      await slot(1);
      await expect(website({ timeSlot: '08:30 PM' })).resolves.toMatchObject({ registrationNo: expect.any(String) });
      await office();
      await expect(createHelpNowRegistration({ ...visit({ phone: '9811100026' }), serviceName: 'Dish Washing' })).resolves.toBeDefined();
    });

    it('does not let the time be changed on a call that became a job', async () => {
      const call = await makeCall();
      await convertCall(call.id, { serviceId: world.ac.id }, payload(world.admin));
      await expect(updateRegistration(call.id, { preferredDate: date, timeSlot: SLOT }, { name: 'Office' })).rejects.toMatchObject({ errors: [expect.objectContaining({ code: 'CALL_FOLLOWS_JOB' })] });
    });
  });
});
