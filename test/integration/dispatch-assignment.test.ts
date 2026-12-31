import request from 'supertest';
import { createApp } from '../../src/app';
import { DispatchQueueModel } from '../../src/modules/dispatch/dispatchQueue.model';
import { queueJob, runDispatchWorkerOnce } from '../../src/modules/dispatch/dispatchQueue.service';
import { assignJob } from '../../src/modules/dispatch/dispatch.service';
import { AssignmentHistoryModel } from '../../src/modules/service-requests/assignmentHistory.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { trigger } from '../../src/lib/notifications';
import { connectTestReplicaSet, disconnectTestDb } from '../setup/testDb';
import { AC_PERSON, inDays, later, makeCompany, makeCompanyTechnician, makeEmployee, makeJob, payload, PINCODE, setDispatch, setUpRealRules, setUpWorld, termitePerson, World } from '../setup/jobs';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));

// One set of rules decides who may do a job, whichever way the job is given
// out: assign, reassign, the Dispatch Board, a repeat visit, the vendor's own
// screen and the automatic queue.

const app = createApp();
const codes = (res: request.Response) => (res.body.errors as { code: string }[]).map((e) => e.code);

describe('Giving a job to somebody', () => {
  jest.setTimeout(120_000);
  let world: World;

  beforeAll(async () => { await connectTestReplicaSet(); await setUpRealRules(); });
  afterAll(disconnectTestDb);
  beforeEach(async () => { world = await setUpWorld(); await setDispatch(); (trigger as jest.Mock).mockClear(); });

  const post = (path: string, body: object, by = world.admin) => request(app).post(`/api/v1/service-requests/${path}`).set(by.header).send(body);
  const reload = (job: { id?: string }) => ServiceRequestModel.findById(job.id).lean().orFail();
  const employee = (id: string, more: object = {}) => ({ assigneeType: 'EMPLOYEE', assigneeId: id, method: 'MANUAL', ...more });

  describe('somebody who does other work', () => {
    it('is refused on every path, also with an override', async () => {
      const pest = await makeEmployee(world, 'Pest person', termitePerson());
      const right = await makeEmployee(world, 'AC person');
      const company = await makeCompany('Pest company', termitePerson());

      const open = await makeJob(world);
      for (const body of [employee(pest.employeeId), employee(pest.employeeId, { override: true, reason: 'Nobody else' }), { assigneeType: 'VENDOR', assigneeId: company.vendorId, method: 'MANUAL' }]) {
        const res = await post(`${open.id}/assign`, body);
        expect(res.status).toBe(409);
        expect(codes(res)).toEqual(expect.arrayContaining(['INELIGIBLE_ASSIGNEE', 'CATEGORY_MISMATCH']));
        expect(res.body.message).toContain('This is Home Appliances work; they do Pest Control');
      }

      const board = await post(`${open.id}/dispatch`, { ...employee(pest.employeeId), branchId: world.branch.id });
      expect(board.status).toBe(409);
      expect(codes(board)).toContain('CATEGORY_MISMATCH');
      expect(await reload(open)).toMatchObject({ status: 'ASSIGNED_TO_BRANCH' });

      expect((await post(`${open.id}/assign`, employee(right.employeeId))).status).toBe(200);
      const moved = await post(`${open.id}/reassign`, { ...employee(pest.employeeId), reason: 'Change' });
      expect(moved.status).toBe(409);
      expect(codes(moved)).toContain('CATEGORY_MISMATCH');
      expect(String((await reload(open)).assigneeId)).toBe(right.employeeId);

      const finished = await makeJob(world, { status: 'CLOSED', assigneeType: 'EMPLOYEE', assigneeId: right.employeeId, completedAt: new Date(), closedAt: new Date() });
      const repeat = await post(`${finished.id}/reopen`, { reason: 'Still leaking', technician: 'DIFFERENT', assigneeType: 'EMPLOYEE', assigneeId: pest.employeeId, override: true });
      expect(repeat.status).toBe(409);
      expect(codes(repeat)).toContain('CATEGORY_MISMATCH');
      // Refused before anything was written.
      expect(await reload(finished)).toMatchObject({ status: 'CLOSED' });
      expect(await ServiceRequestModel.countDocuments({ isReopen: true })).toBe(0);
    });

    it('never gets a job from the automatic queue', async () => {
      await makeEmployee(world, 'Pest person', termitePerson());
      await makeCompany('Pest company', termitePerson());
      const job = await makeJob(world);
      await queueJob(job.id, 'NEW');
      await runDispatchWorkerOnce({ now: later(11) });
      expect(await reload(job)).toMatchObject({ status: 'ASSIGNED_TO_BRANCH' });
      const [entry] = await DispatchQueueModel.find().lean();
      expect(entry.lastReason).toBe('Nobody is free and suitable: 2 do other kinds of work');

      const right = await makeEmployee(world, 'AC person');
      await runDispatchWorkerOnce({ now: later(20) });
      expect(String((await reload(job)).assigneeId)).toBe(right.employeeId);
    });

    it('is not put on a job by their own company either', async () => {
      const company = await makeCompany('Mixed company', { ...AC_PERSON, businessCategories: ['HOME_APPLIANCES', 'PEST_CONTROL'], skillKeys: ['AC_SERVICE', 'TERMITE'] });
      const pest = await makeCompanyTechnician(company.vendorId, 'Pest person', termitePerson());
      const right = await makeCompanyTechnician(company.vendorId, 'AC person');
      const job = await makeJob(world);
      expect((await post(`${job.id}/assign`, { assigneeType: 'VENDOR', assigneeId: company.vendorId, method: 'BYPASS' })).status).toBe(200);
      const allocate = (technicianUserId: string) => request(app).patch(`/api/v1/service-requests/${job.id}/vendor-technician`).set(company.owner.header).send({ technicianUserId });
      const refused = await allocate(pest.id);
      expect(refused.status).toBe(409);
      expect(codes(refused)).toContain('CATEGORY_MISMATCH');
      expect((await allocate(right.id)).status).toBe(200);
      expect(String((await reload(job)).vendorTechnicianUserId)).toBe(right.id);
    });
  });

  it('refuses a missing skill, an expired or unchecked certificate, and somebody who is switched off', async () => {
    const job = await makeJob(world, { serviceId: world.termite._id, scheduledDate: inDays(3) });
    const tryIt = async (employeeId: string, override = false) => codes(await post(`${job.id}/assign`, employee(employeeId, override ? { override: true, reason: 'Please' } : {})));

    expect(await tryIt((await makeEmployee(world, 'No skill', { ...termitePerson(), skillKeys: [] })).employeeId, true)).toContain('SKILL_MISSING');
    expect(await tryIt((await makeEmployee(world, 'Expired', termitePerson(inDays(-1)))).employeeId, true)).toContain('CERTIFICATE_EXPIRED');
    // Good today, but not on the day of the visit.
    expect(await tryIt((await makeEmployee(world, 'Ends too soon', termitePerson(inDays(1)))).employeeId)).toContain('CERTIFICATE_EXPIRED');
    expect(await tryIt((await makeEmployee(world, 'Unchecked', termitePerson(inDays(300), 'PENDING'))).employeeId)).toContain('CERTIFICATE_MISSING');
    expect(await tryIt((await makeEmployee(world, 'Off', termitePerson(inDays(300)), { active: false })).employeeId, true)).toContain('INACTIVE');
    const blocked = await makeCompany('Blocked company', termitePerson(inDays(300)), { blacklisted: true });
    expect(codes(await post(`${job.id}/assign`, { assigneeType: 'VENDOR', assigneeId: blocked.vendorId, method: 'MANUAL' }))).toContain('INACTIVE');
    expect(await reload(job)).toMatchObject({ status: 'ASSIGNED_TO_BRANCH' });

    const good = await makeEmployee(world, 'Valid', termitePerson(inDays(300)));
    expect((await post(`${job.id}/assign`, employee(good.employeeId))).status).toBe(200);
  });

  it('lets a manager overlook a soft problem with a reason, and nobody else', async () => {
    const far = await makeEmployee(world, 'Far away', { ...AC_PERSON, preferredPincodes: ['110001'] });
    const job = await makeJob(world);
    const plain = await post(`${job.id}/assign`, employee(far.employeeId), world.manager);
    expect(plain.status).toBe(409);
    expect(plain.body.errors).toContainEqual(expect.objectContaining({ code: 'OUTSIDE_AREA', hard: false }));

    const noReason = await post(`${job.id}/assign`, employee(far.employeeId, { override: true }), world.manager);
    expect(codes(noReason)).toContain('OVERRIDE_REASON_REQUIRED');

    const done = await post(`${job.id}/assign`, employee(far.employeeId, { override: true, reason: 'Agreed on the phone' }), world.manager);
    expect(done.status).toBe(200);
    const [line] = await AssignmentHistoryModel.find({ serviceRequestId: job.id }).lean();
    expect(line).toMatchObject({ action: 'ASSIGNED', mode: 'OVERRIDE', reason: 'Agreed on the phone', statusBefore: 'ASSIGNED_TO_BRANCH', statusAfter: 'ASSIGNED_TO_EMPLOYEE' });
    expect(line.overriddenBlockers).toEqual([expect.objectContaining({ code: 'OUTSIDE_AREA' })]);
  });

  it('refuses two jobs at the same time for one person, also when both are given out at the same moment', async () => {
    const one = await makeEmployee(world, 'Only one');
    const slot = { scheduledDate: inDays(2), scheduledSlot: '10:00 AM - 12:00 PM' };
    const jobs = await Promise.all([makeJob(world, slot), makeJob(world, slot), makeJob(world, slot)]);
    const results = await Promise.allSettled(jobs.map((job) => assignJob(job.id, { assigneeType: 'EMPLOYEE', assigneeId: one.employeeId, method: 'MANUAL' }, payload(world.admin))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ statusCode: 409 });
    expect(await ServiceRequestModel.countDocuments({ assigneeId: one.employeeId })).toBe(1);

    const clash = await post(`${jobs.find((_, i) => results[i].status === 'rejected')!.id}/assign`, employee(one.employeeId));
    expect(codes(clash)).toContain('SLOT_CONFLICT');
  });

  it('refuses a full day and a day off, softly', async () => {
    const busy = await makeEmployee(world, 'Busy', AC_PERSON, { dailyCapacity: 1 });
    const day = inDays(2);
    await makeJob(world, { status: 'ACCEPTED', assigneeType: 'EMPLOYEE', assigneeId: busy.employeeId, scheduledDate: day });
    const job = await makeJob(world, { scheduledDate: day });
    expect(codes(await post(`${job.id}/assign`, employee(busy.employeeId)))).toContain('CAPACITY_FULL');
    const weekday = new Date(day.getTime() + 5.5 * 3_600_000).getUTCDay();
    const off = await makeEmployee(world, 'Off that day', { ...AC_PERSON, workingDays: [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== weekday) });
    expect(codes(await post(`${job.id}/assign`, employee(off.employeeId)))).toContain('DAY_OFF');
  });

  it('moves a running job to somebody else, tells everyone, and starts the new person afresh', async () => {
    const first = await makeEmployee(world, 'First');
    const second = await makeEmployee(world, 'Second');
    const job = await makeJob(world, {
      status: 'TECHNICIAN_EN_ROUTE', assigneeType: 'EMPLOYEE', assigneeId: first.employeeId, assignedAt: later(-60), acceptedAt: later(-50), enRouteAt: later(-5),
      lastLocation: { lat: 28.5, lng: 77.3, at: new Date(), userId: first.id },
    });
    const res = await post(`${job.id}/reassign`, { ...employee(second.employeeId), reason: 'First one fell ill', recommended: true }, world.manager);
    expect(res.status).toBe(200);
    const now = await ServiceRequestModel.findById(job.id).select('+lastLocation').lean().orFail();
    expect(now).toMatchObject({ status: 'ASSIGNED_TO_EMPLOYEE' });
    expect(String(now.assigneeId)).toBe(second.employeeId);
    expect(now.acceptDueAt).toBeInstanceOf(Date);
    for (const gone of ['acceptedAt', 'enRouteAt', 'lastLocation'] as const) expect(now[gone]).toBeUndefined();

    const line = await AssignmentHistoryModel.findOne({ serviceRequestId: job.id }).lean().orFail();
    expect(line).toMatchObject({ action: 'REASSIGNED', mode: 'RECOMMENDED', reason: 'First one fell ill', statusBefore: 'TECHNICIAN_EN_ROUTE', statusAfter: 'ASSIGNED_TO_EMPLOYEE', actorRole: 'BRANCH_MANAGER' });
    expect(String(line.fromAssigneeId)).toBe(first.employeeId);
    expect(line.notified!.map((n) => [n.to, n.userId && String(n.userId)])).toEqual(expect.arrayContaining([['NEW_ASSIGNEE', second.id], ['PREVIOUS_ASSIGNEE', first.id]]));
  });

  it('keeps a manager to the own branch and partner owners out', async () => {
    const theirs = await makeEmployee(world, 'Of Noida');
    const job = await makeJob(world);
    expect((await post(`${job.id}/assign`, employee(theirs.employeeId), world.otherManager)).status).toBe(404);
    const other = await makeEmployee(world, 'Of Pune', AC_PERSON, { branchId: world.otherBranch.id });
    expect((await post(`${job.id}/assign`, employee(other.employeeId), world.manager)).status).toBe(403);
    // Head office may choose any branch's person, but the job belongs to this one.
    expect((await post(`${job.id}/assign`, employee(other.employeeId))).status).toBe(409);

    const company = await makeCompany('Owner tries');
    const own = await makeJob(world, { status: 'ASSIGNED_TO_VENDOR', assigneeType: 'VENDOR', assigneeId: company.vendorId });
    expect((await post(`${own.id}/reassign`, { assigneeType: 'VENDOR', assigneeId: company.vendorId, method: 'MANUAL', reason: 'x' }, company.owner)).status).toBe(403);
    for (const path of [`service-requests/${own.id}/recommendations`, 'dispatch/queue', `dispatch/attempts?serviceRequestId=${own.id}`]) {
      expect((await request(app).get(`/api/v1/${path}`).set(company.owner.header)).status).toBe(403);
    }
  });

  it('recommends people with plain reasons, and shows the others only on request', async () => {
    const near = await makeEmployee(world, 'Good match');
    await makeEmployee(world, 'Pest person', termitePerson());
    await makeEmployee(world, 'Empty profile', null);
    const company = await makeCompany('AC company');
    await makeCompanyTechnician(company.vendorId, 'Company technician');
    const job = await makeJob(world);
    const get = (query = '', by = world.manager) => request(app).get(`/api/v1/service-requests/${job.id}/recommendations${query}`).set(by.header);

    const short = await get();
    expect(short.status).toBe(200);
    expect(short.body.data.eligible.map((c: { name: string }) => c.name).sort()).toEqual(['AC company', 'Company technician', 'Good match']);
    expect(short.body.data.ineligible).toEqual([]);
    const best = short.body.data.eligible.find((c: { assigneeId: string }) => c.assigneeId === near.employeeId);
    expect(best).toMatchObject({ partnerType: 'EMPLOYEE', blockers: [], matchingSkills: ['AC servicing'], serviceArea: { matches: true }, availability: { available: true } });
    expect(best.reasons).toEqual(expect.arrayContaining(['Does Home Appliances work', 'Knows AC servicing', `Works in ${PINCODE}`]));
    expect(short.body.data.job).toMatchObject({ service: 'AC service', businessCategoryLabel: 'Home Appliances', requiredSkills: ['AC servicing'], assignee: null });
    expect(short.body.data.settings).toMatchObject({ mode: 'HYBRID', delayMinutes: 10, canOverride: true });

    const all = await get('?includeIneligible=true');
    const why = new Map(all.body.data.ineligible.map((c: { name: string; blockers: { code: string }[] }) => [c.name, c.blockers.map((b) => b.code)]));
    expect(why.get('Pest person')).toContain('CATEGORY_MISMATCH');
    expect(why.get('Empty profile')).toEqual(['PROFILE_INCOMPLETE']);
    expect((await get('', world.otherManager)).status).toBe(404);

    // The old list keeps its shape and follows the same rules.
    const old = await request(app).get(`/api/v1/service-requests/${job.id}/assignment-candidates`).set(world.manager.header);
    expect(old.status).toBe(200);
    expect(JSON.stringify(old.body.data)).not.toContain('Pest person');
  });
});
