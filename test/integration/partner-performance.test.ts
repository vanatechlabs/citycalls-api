import request from 'supertest';
import { createApp } from '../../src/app';
import { HappyCallModel } from '../../src/modules/follow-up/happyCalls.model';
import { AssignmentHistoryModel } from '../../src/modules/service-requests/assignmentHistory.model';
import { connectTestReplicaSet, disconnectTestDb } from '../setup/testDb';
import { inDays, later, makeCompany, makeCompanyTechnician, makeEmployee, makeJob, setUpRealRules, setUpWorld, termitePerson, World } from '../setup/jobs';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));

// One calculation feeds the performance page, the technician report, the
// vendor list and what a technician sees about themselves.

const app = createApp();

describe('Partner performance', () => {
  jest.setTimeout(120_000);
  let world: World;
  let busy: Awaited<ReturnType<typeof makeEmployee>>;
  let helper: Awaited<ReturnType<typeof makeEmployee>>;
  const start = inDays(-2);

  beforeAll(async () => { await connectTestReplicaSet(); await setUpRealRules(); });
  afterAll(disconnectTestDb);

  /** A finished visit: 10 minutes to accept, 30 on the road, an hour of work. */
  const finished = (who: object, more: object = {}) => makeJob(world, {
    status: 'CLOSED', assignedAt: start, acceptedAt: later(10, start), enRouteAt: later(20, start), arrivedAt: later(50, start), workStartedAt: later(55, start), completedAt: later(110, start),
    slotStartAt: later(0, start), slotEndAt: later(60, start), closedAt: later(120, start), ...who, ...more,
  });
  const line = (jobId: unknown, action: string, more: object) => AssignmentHistoryModel.create({ serviceRequestId: jobId, action, actorId: world.admin.id, actorRole: 'SUPER_ADMIN', method: 'MANUAL', timestamp: start, ...more });
  const get = (path: string, by = world.admin) => request(app).get(`/api/v1/${path}`).set(by.header);

  beforeEach(async () => {
    world = await setUpWorld();
    busy = await makeEmployee(world, 'Busy person');
    helper = await makeEmployee(world, 'Helper person');
    const mine = { assigneeType: 'EMPLOYEE', assigneeId: busy.employeeId };
    const to = { toAssigneeType: 'EMPLOYEE', toAssigneeId: busy.employeeId };
    const done = [
      ...await Promise.all([0, 1, 2, 3].map(() => finished(mine))),
      await finished(mine, { arrivedAt: later(80, start), completedAt: later(140, start) }),
      // The customer needed another visit; the helper went.
      await finished(mine, { status: 'REOPENED' }),
    ];
    await finished({ assigneeType: 'EMPLOYEE', assigneeId: helper.employeeId }, { isReopen: true, originalServiceRequestId: done[5]._id });
    for (const job of done) await line(job._id, 'ACCEPTED', to);
    await HappyCallModel.create([
      { serviceRequestId: done[0]._id, customerId: world.customer._id, outcomeStatus: 'SUCCESSFUL', customerSatisfaction: 5 },
      { serviceRequestId: done[5]._id, customerId: world.customer._id, outcomeStatus: 'CUSTOMER_DISSATISFIED', customerSatisfaction: 2 },
      { serviceRequestId: done[1]._id, customerId: world.customer._id },
    ]);
    await makeJob(world, { ...mine, status: 'CANCELLED', cancelledAt: start, cancelledBy: 'CUSTOMER', assignedAt: start });
    await makeJob(world, { ...mine, status: 'CANCELLED', cancelledAt: start, cancelledBy: 'PARTNER', assignedAt: start });
    // Four jobs somebody else has now: said no, did not answer, gave back, and moved by the office.
    const lost = await Promise.all([0, 1, 2, 3].map(() => makeJob(world, { status: 'ACCEPTED', assigneeType: 'EMPLOYEE', assigneeId: helper.employeeId, assignedAt: new Date() })));
    for (const job of lost) await line(job._id, 'ASSIGNED', to);
    await line(lost[0]._id, 'REJECTED', { ...to, statusBefore: 'ASSIGNED_TO_EMPLOYEE' });
    await line(lost[1]._id, 'ESCALATED', { ...to, statusBefore: 'ASSIGNED_TO_EMPLOYEE' });
    await line(lost[2]._id, 'ACCEPTED', to);
    await line(lost[2]._id, 'REJECTED', { ...to, statusBefore: 'ACCEPTED' });
    await line(lost[3]._id, 'REASSIGNED', { fromAssigneeType: 'EMPLOYEE', fromAssigneeId: busy.employeeId, toAssigneeType: 'EMPLOYEE', toAssigneeId: helper.employeeId, statusBefore: 'ACCEPTED' });
  });

  it('counts jobs, answers, times and ratings, each for the right person', async () => {
    const res = await get(`performance/partners/EMPLOYEE/${busy.employeeId}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ kind: 'EMPLOYEE', name: 'Busy person', branchName: 'Noida', businessCategories: ['Home Appliances'] });
    expect(res.body.data.numbers).toMatchObject({
      assigned: 12, accepted: 7, rejected: 1, missed: 1, givenUp: 1, completed: 6, cancelled: 2, cancelledByPartner: 1, reassigned: 1, reopened: 1, openJobs: 0, enoughJobs: true,
      acceptanceRate: 0.7778, completionRate: 0.75, reopenRate: 0.1667, firstTimeRate: 0.8333, onTimeRate: 0.8333, onTimeJobs: 6,
      responseMinutes: { average: 10, jobs: 6 }, workMinutes: { average: 60, jobs: 6 }, travelMinutes: { average: 35, jobs: 6 },
      rating: 3.5, ratingCount: 2, happyCalls: { successful: 1, dissatisfied: 1, followUp: 0, unreachable: 0, waiting: 1 },
    });
    expect(res.body.data.latestJobs).toHaveLength(8);
    expect(res.body.data.definitions.map((d: { key: string }) => d.key)).toEqual(expect.arrayContaining(['completionRate', 'firstTimeRate', 'onTimeRate']));

    // The repeat visit is not a black mark for who went back; and one job is too few for percentages.
    const other = await get(`performance/partners/EMPLOYEE/${helper.employeeId}`);
    expect(other.body.data.numbers).toMatchObject({ completed: 1, reopened: 0, openJobs: 4, enoughJobs: false, completionRate: null, reopenRate: null, firstTimeRate: null });
  });

  it('gives the same numbers on every screen', async () => {
    const { numbers } = (await get(`performance/partners/EMPLOYEE/${busy.employeeId}`)).body.data;
    const list = await get('performance/partners?partnerType=EMPLOYEE&sort=completed&dir=desc');
    expect(list.body.meta).toMatchObject({ total: 2 });
    expect(list.body.data.items.map((p: { name: string }) => p.name)).toEqual(['Busy person', 'Helper person']);
    expect(list.body.data.items[0].numbers).toEqual(numbers);
    expect((await get('performance/me', busy)).body.data.numbers).toEqual(numbers);
    const report = await get('reports/technician-performance');
    expect(report.body.data.find((r: { employeeId: string }) => r.employeeId === busy.employeeId)).toEqual({ employeeId: busy.employeeId, name: 'Busy person', assigned: numbers.assigned, completed: numbers.completed, completionRate: numbers.completionRate, enoughJobs: true });

    const company = await makeCompany('AC company');
    const member = await makeCompanyTechnician(company.vendorId, 'Member');
    for (let i = 0; i < 3; i++) await finished({ assigneeType: 'VENDOR', assigneeId: company.vendorId, vendorTechnicianUserId: i < 2 ? member.id : undefined });
    const theirs = (await get(`performance/partners/VENDOR/${company.vendorId}`)).body.data;
    expect(theirs.numbers).toMatchObject({ completed: 3, assigned: 3 });
    expect(theirs.technicians).toEqual([expect.objectContaining({ name: 'Member', numbers: expect.objectContaining({ completed: 2 }) })]);
    const own = (await get('performance/vendor', company.owner)).body.data;
    expect(own.numbers).toEqual(theirs.numbers);
    expect(own.technicians[0].numbers).toEqual(theirs.technicians[0].numbers);
    expect((await get('performance/me', member)).body.data).toMatchObject({ kind: 'VENDOR_TECHNICIAN', numbers: { completed: 2 } });
    const vendors = (await get('vendors/performance')).body.data;
    expect(vendors.find((v: { vendorId: string }) => v.vendorId === company.vendorId)).toMatchObject({ total: 3, completed: 3, completedLast30: 3 });
  });

  it('filters by day, kind of work and name', async () => {
    const pest = await makeEmployee(world, 'Pest person', termitePerson());
    await finished({ assigneeType: 'EMPLOYEE', assigneeId: pest.employeeId }, { serviceId: world.termite._id });
    const names = async (query: string) => (await get(`performance/partners?partnerType=EMPLOYEE&sort=name&dir=asc&${query}`)).body.data.items.map((p: { name: string }) => p.name);
    expect(await names('businessCategory=PEST_CONTROL')).toEqual(['Pest person']);
    expect(await names('q=help')).toEqual(['Helper person']);
    const day = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const one = (query: string) => get(`performance/partners/EMPLOYEE/${busy.employeeId}?${query}`);
    expect((await one(`from=${day(inDays(-4))}&to=${day(inDays(1))}`)).body.data.numbers.completed).toBe(6);
    expect((await one(`from=${day(inDays(1))}`)).body.data.numbers).toMatchObject({ completed: 0, rating: null });
    expect((await one(`from=${day(inDays(1))}&to=${day(inDays(0))}`)).status).toBe(422);
  });

  it('shows a branch manager the own people only, and field staff nobody else', async () => {
    expect((await get(`performance/partners/EMPLOYEE/${busy.employeeId}`, world.manager)).status).toBe(200);
    expect((await get(`performance/partners/EMPLOYEE/${busy.employeeId}`, world.otherManager)).status).toBe(404);
    expect((await get('performance/partners?partnerType=EMPLOYEE', world.otherManager)).body.data.items).toEqual([]);
    // Asking for another branch by hand changes nothing.
    expect((await get(`performance/partners?partnerType=EMPLOYEE&branchId=${world.branch.id}`, world.otherManager)).body.data.items).toEqual([]);
    const company = await makeCompany('Curious company');
    for (const by of [busy, company.owner, world.customerUser]) expect((await get('performance/partners', by)).status).toBe(403);
    expect((await get('performance/vendor', busy)).status).toBe(403);
    expect((await get('performance/me', world.manager)).status).toBe(403);
  });
});
