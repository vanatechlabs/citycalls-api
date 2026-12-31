import request from 'supertest';
import { createApp } from '../../src/app';
import { trigger } from '../../src/lib/notifications';
import { emitTechnicianLocationUpdated } from '../../src/realtime';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { getTracking, recordLocation } from '../../src/modules/service-requests/tracking.service';
import { connectTestReplicaSet, disconnectTestDb } from '../setup/testDb';
import { address, HOME, later, makeCompany, makeCompanyTechnician, makeEmployee, makeJob, payload, setDispatch, setUpRealRules, setUpWorld, World } from '../setup/jobs';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/realtime', () => ({ emitServiceRequestStatusChanged: jest.fn(), emitServiceRequestAssigned: jest.fn(), emitGateAccessChanged: jest.fn(), emitTechnicianLocationUpdated: jest.fn(), emitNotificationNew: jest.fn() }));

// Where the technician is: shown while the job runs, to those who may see the
// job, and never longer than that.

const app = createApp();

describe('Following a technician', () => {
  jest.setTimeout(120_000);
  let world: World;
  let technician: Awaited<ReturnType<typeof makeEmployee>>;

  beforeAll(async () => { await connectTestReplicaSet(); await setUpRealRules(); });
  afterAll(disconnectTestDb);
  beforeEach(async () => { world = await setUpWorld(); await setDispatch(); technician = await makeEmployee(world, 'Technician'); jest.clearAllMocks(); });

  const FAR = { lat: 28.60, lng: 77.40 };
  const onTheWay = (more: object = {}) => makeJob(world, {
    status: 'TECHNICIAN_EN_ROUTE', assigneeType: 'EMPLOYEE', assigneeId: technician.employeeId, assignedAt: later(-60), acceptedAt: later(-50), enRouteAt: later(-10),
    addressSnapshot: { ...address, geo: HOME, geoSource: 'MAP_PIN', geoAccuracy: 'EXACT' }, ...more,
  });
  const ping = (id: string, body: object, by: { header: Record<string, string> } = technician) => request(app).post(`/api/v1/service-requests/${id}/location-ping`).set(by.header).send(body);
  const track = (id: string, by: { header: Record<string, string> } = world.manager) => request(app).get(`/api/v1/service-requests/${id}/tracking`).set(by.header);

  it('shows the office a live position, and says so when it gets old', async () => {
    const job = await onTheWay();
    expect((await track(job.id)).body.data).toMatchObject({ state: 'UNAVAILABLE', location: null, technician: { name: 'Technician', partnerType: 'EMPLOYEE', phone: technician.user.mobile } });
    expect((await ping(job.id, { ...FAR, accuracy: 12 })).status).toBe(200);
    const live = (await track(job.id)).body.data;
    expect(live).toMatchObject({ jobStatus: 'TECHNICIAN_EN_ROUTE', state: 'LIVE', location: { ...FAR, accuracy: 12 }, destination: { ...HOME, accuracy: 'EXACT' } });
    expect(live.distanceKm).toBeGreaterThan(5);
    expect(live.steps.filter((s: { at: string | null }) => s.at).map((s: { key: string }) => s.key)).toEqual(['BOOKED', 'ASSIGNED', 'ACCEPTED', 'EN_ROUTE']);

    const at = (minutes: number) => getTracking(job.id, 'ALL', payload(world.admin), later(minutes));
    expect((await at(1)).state).toBe('LIVE');
    expect(await at(3)).toMatchObject({ state: 'STALE', location: FAR });
  });

  it('gives another branch, another technician and another customer nothing', async () => {
    const job = await onTheWay();
    await ping(job.id, FAR);
    const stranger = await makeEmployee(world, 'Stranger');
    const company = await makeCompany('Other company');
    for (const by of [world.otherManager, stranger, company.owner]) expect((await track(job.id, by)).status).toBe(404);
    expect((await ping(job.id, FAR, stranger)).status).toBe(404);
    // The office can't invent a position, nor can the customer.
    expect((await ping(job.id, FAR, world.admin)).status).toBe(403);
    // And it is not part of the job as other screens load it.
    const plain = await request(app).get(`/api/v1/service-requests/${job.id}`).set(world.manager.header);
    expect(plain.status).toBe(200);
    expect(JSON.stringify(plain.body)).not.toContain('lastLocation');
  });

  it('shows the customer the visit only, without the technician’s number', async () => {
    const job = await onTheWay({ status: 'ACCEPTED', enRouteAt: undefined });
    await ping(job.id, FAR);
    expect(emitTechnicianLocationUpdated).not.toHaveBeenCalled();
    expect((await track(job.id)).body.data).toMatchObject({ state: 'LIVE' });
    expect((await track(job.id, world.customerUser)).body.data).toMatchObject({ state: 'NOT_STARTED', location: null });
    await ServiceRequestModel.updateOne({ _id: job._id }, { $set: { status: 'TECHNICIAN_EN_ROUTE' } });
    await ping(job.id, { ...FAR, recordedAt: later(0) });
    expect(emitTechnicianLocationUpdated).toHaveBeenCalledWith(job.id, expect.objectContaining({ geo: FAR, state: 'LIVE' }));
    expect((await track(job.id, world.customerUser)).body.data).toMatchObject({ state: 'LIVE', location: FAR, technician: { name: 'Technician', phone: null } });
  });

  it('stops the moment the job is finished, on hold or with somebody else', async () => {
    const job = await onTheWay();
    await ping(job.id, FAR);
    await ServiceRequestModel.updateOne({ _id: job._id }, { $set: { status: 'CLOSED', closedAt: new Date() } });
    for (const by of [world.manager, world.customerUser]) expect((await track(job.id, by)).body.data).toMatchObject({ state: 'ENDED', location: null, distanceKm: null });
    const late = await ping(job.id, FAR);
    expect([late.status, late.body.errors[0].code]).toEqual([409, 'JOB_NOT_ACTIVE']);

    const held = await onTheWay({ status: 'ON_HOLD' });
    expect((await ping(held.id, FAR)).status).toBe(409);

    const moved = await onTheWay();
    await ping(moved.id, FAR);
    const next = await makeEmployee(world, 'Next one');
    const res = await request(app).post(`/api/v1/service-requests/${moved.id}/reassign`).set(world.manager.header).send({ assigneeType: 'EMPLOYEE', assigneeId: next.employeeId, method: 'MANUAL', reason: 'Car broke down' });
    expect(res.status).toBe(200);
    expect((await track(moved.id)).body.data).toMatchObject({ state: 'NOT_STARTED', location: null, technician: { name: 'Next one' } });
    expect((await ping(moved.id, FAR)).status).toBe(404);
  });

  it('takes a list kept while offline once, in the right order, and never goes back in time', async () => {
    const job = await onTheWay();
    const point = (minutes: number, lat: number) => ({ lat, lng: 77.35, recordedAt: later(minutes).toISOString() });
    const points = [point(-3, 28.63), point(-9, 28.69), point(-6, 28.66), point(-55, 28.9)];
    // As the app sends it: the newest beside the list, and one from before the job was accepted.
    const first = await ping(job.id, { lat: 28.63, lng: 77.35, points });
    expect(first.body.data).toMatchObject({ accepted: 3, ignored: 1 });
    const spot = async () => (await ServiceRequestModel.findById(job.id).select('+lastLocation').lean().orFail()).lastLocation;
    expect(await spot()).toMatchObject({ lat: 28.63 });
    expect((await track(job.id)).body.data.state).toBe('STALE');
    expect((await ping(job.id, { points })).body.data).toMatchObject({ accepted: 0, ignored: 4 });
    expect((await ping(job.id, { points: [point(-5, 28.65)] })).body.data).toMatchObject({ accepted: 0 });
    expect(await spot()).toMatchObject({ lat: 28.63 });
    // A phone whose clock is ahead can't block the real positions after it.
    await ping(job.id, point(600, 28.62));
    expect((await spot())!.at.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await ping(job.id, { points: Array.from({ length: 201 }, () => point(0, 28.6)) })).status).toBe(422);
    expect((await ping(job.id, { points: [] , lat: 200, lng: 0 })).status).toBe(422);
  });

  it('tells the customer once when the technician is nearly there, never from a rough address', async () => {
    const near = { lat: HOME.lat + 0.001, lng: HOME.lng };
    const alerts = () => (trigger as jest.Mock).mock.calls.filter(([key]) => key === 'TECHNICIAN_NEARBY').length;
    const job = await onTheWay();
    await ping(job.id, FAR);
    expect(alerts()).toBe(0);
    expect((await ping(job.id, near)).body.data).toMatchObject({ nearbyAlertSent: true });
    await ping(job.id, near);
    expect(alerts()).toBe(1);
    const rough = await onTheWay({ addressSnapshot: { ...address, geo: HOME, geoSource: 'PINCODE', geoAccuracy: 'APPROXIMATE' } });
    await ping(rough.id, near);
    expect(alerts()).toBe(1);
    expect((await track(rough.id)).body.data).toMatchObject({ destination: { accuracy: 'APPROXIMATE' } });
  });

  it('follows the chosen technician of a partner company, not its owner', async () => {
    const company = await makeCompany('AC company');
    const member = await makeCompanyTechnician(company.vendorId, 'Member');
    const job = await onTheWay({ assigneeType: 'VENDOR', assigneeId: company.vendorId, vendorTechnicianUserId: member.id });
    expect((await ping(job.id, FAR, company.owner)).status).toBe(403);
    expect((await ping(job.id, FAR, member)).status).toBe(200);
    expect((await track(job.id)).body.data).toMatchObject({ state: 'LIVE', technician: { name: 'Member', partnerType: 'VENDOR_TECHNICIAN', vendorName: 'AC company' } });
    expect((await track(job.id, company.owner)).body.data.state).toBe('LIVE');
    expect(await recordLocation(job.id, [{ ...FAR }], 'OWN', payload(member), later(1))).toMatchObject({ accepted: 1 });
  });
});
