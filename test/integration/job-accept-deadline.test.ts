import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { AssignmentHistoryModel } from '../../src/modules/service-requests/assignmentHistory.model';
import { UserModel } from '../../src/modules/users/users.model';
import { trigger } from '../../src/lib/notifications';
import { acceptDueFrom, recordAssigneeDecision, runAcceptDeadlineCheck } from '../../src/lib/jobAcceptance';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));

// New jobs must be accepted within the window, else they go back to the
// office; a rejection reaches the office with its reason.
describe('Job accept window', () => {
  jest.setTimeout(120000);
  let db: MongoMemoryServer;
  const creator = new Types.ObjectId();
  const tech = new Types.ObjectId();
  let n = 0;

  beforeAll(async () => {
    db = await MongoMemoryServer.create();
    await mongoose.connect(db.getUri());
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });
  beforeEach(async () => {
    for (const c of Object.values(mongoose.connection.collections)) await c.deleteMany({});
    (trigger as jest.Mock).mockClear();
    await UserModel.create({ name: 'Office', mobile: '9000000100', passwordHash: 'x', role: 'ADMIN' });
  });

  function job(extra: Record<string, unknown>) {
    return ServiceRequestModel.create({
      number: `SR-T-${++n}`,
      customerId: new Types.ObjectId(),
      serviceId: new Types.ObjectId(),
      source: 'ADMIN',
      createdBy: creator,
      addressSnapshot: { line1: 'B-1', city: 'Noida', state: 'UP', pinCode: '201301' },
      assigneeType: 'EMPLOYEE',
      assigneeId: tech,
      status: 'ASSIGNED_TO_EMPLOYEE',
      ...extra,
    });
  }

  it('sends an unanswered job back to the office after the window', async () => {
    const late = await job({ acceptDueAt: new Date(Date.now() - 60_000) });
    const fresh = await job({ acceptDueAt: acceptDueFrom() });
    expect(await runAcceptDeadlineCheck()).toEqual({ expired: 1 });

    const after = await ServiceRequestModel.findById(late._id).lean();
    expect(after).toMatchObject({ status: 'REASSIGNMENT_REQUIRED', isEscalated: true, escalationReason: 'NOT_ACCEPTED' });
    expect(after!.acceptDueAt).toBeUndefined();
    expect((await ServiceRequestModel.findById(fresh._id).lean())!.status).toBe('ASSIGNED_TO_EMPLOYEE');
    expect(await AssignmentHistoryModel.countDocuments({ serviceRequestId: late._id, action: 'ESCALATED' })).toBe(1);
    expect(trigger).toHaveBeenCalledWith('JOB_NOT_ACCEPTED', expect.objectContaining({ variables: expect.objectContaining({ number: late.number }) }));

    // Running again changes nothing.
    expect(await runAcceptDeadlineCheck()).toEqual({ expired: 0 });
  });

  it('records a rejection with its reason and alerts the office', async () => {
    const sr = await job({ status: 'REASSIGNMENT_REQUIRED' });
    await recordAssigneeDecision(sr.id, 'ASSIGNED_TO_EMPLOYEE', 'REASSIGNMENT_REQUIRED', { sub: tech.toString(), role: 'TECHNICIAN' } as never, 'Too far from me');
    const saved = await ServiceRequestModel.findById(sr._id).lean();
    expect(saved!.rejection?.reason).toBe('Too far from me');
    expect(await AssignmentHistoryModel.countDocuments({ serviceRequestId: sr._id, action: 'REJECTED', reason: 'Too far from me' })).toBe(1);
    expect(trigger).toHaveBeenCalledWith('JOB_REJECTED', expect.objectContaining({ variables: expect.objectContaining({ reason: 'Too far from me' }) }));
  });

  it('ignores decisions on jobs that were not waiting for an answer', async () => {
    const sr = await job({ status: 'WORK_STARTED' });
    await recordAssigneeDecision(sr.id, 'TECHNICIAN_ARRIVED', 'WORK_STARTED', { sub: tech.toString(), role: 'TECHNICIAN' } as never);
    expect(await AssignmentHistoryModel.countDocuments()).toBe(0);
    expect(trigger).not.toHaveBeenCalled();
  });
});
