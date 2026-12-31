import request from 'supertest';
import { createApp } from '../../src/app';
import { EmployeeModel } from '../../src/modules/employees/employees.model';
import { SubBranchModel, TeamModel } from '../../src/modules/organization/organization.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { UserModel } from '../../src/modules/users/users.model';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';
import { newId, setUpBranch, setUpRights, signedIn } from '../setup/partners';

type Person = Awaited<ReturnType<typeof signedIn>>;

describe('Branches, sub-branches and teams stay consistent with the people in them', () => {
  jest.setTimeout(120000);
  const app = createApp();
  let admin: Person; let boss: Person; let worker: Person;
  let noida: Awaited<ReturnType<typeof setUpBranch>>; let delhi: Awaited<ReturnType<typeof setUpBranch>>;
  const patch = (path: string, body: object, as = admin) => request(app).patch(`/api/v1${path}`).set(as.header).send(body);
  const del = (path: string, as = boss) => request(app).delete(`/api/v1${path}`).set(as.header);
  const codeOf = (res: request.Response) => res.body.errors?.[0]?.code;
  const teamOf = async (userId: string) => String((await EmployeeModel.findOne({ userId }).lean())?.teamId ?? '');

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(async () => {
    await clearTestDb();
    await setUpRights();
    [admin, boss] = [await signedIn('ADMIN'), await signedIn('SUPER_ADMIN')];
    noida = await setUpBranch('Noida', 'NOI');
    delhi = await setUpBranch('Delhi', 'DEL');
    worker = await signedIn('TECHNICIAN', { branchId: noida.branch._id });
    await EmployeeModel.create({ userId: worker.id, branchId: noida.branch._id, subBranchId: noida.subBranch._id });
  });

  it('refuses to switch off or delete a place people still work in, and says who', async () => {
    const branch = await patch(`/branches/${noida.branch.id}`, { active: false }).expect(409);
    expect(codeOf(branch)).toBe('BRANCH_IN_USE');
    expect(branch.body.message).toContain('1 active employee and 1 active team and 1 active sub-branch');
    expect(codeOf(await patch(`/sub-branches/${noida.subBranch.id}`, { active: false }).expect(409))).toBe('SUB_BRANCH_IN_USE');
    await patch(`/sub-branches/${delhi.subBranch.id}`, { active: false }).expect(200);
    // Editing something else on a place that is already off is fine.
    await patch(`/sub-branches/${delhi.subBranch.id}`, { active: false, name: 'Delhi old' }).expect(200);

    // An employee who was switched off still points at the sub-branch.
    await EmployeeModel.updateMany({}, { $set: { active: false } });
    expect(codeOf(await del(`/sub-branches/${noida.subBranch.id}`).expect(409))).toBe('SUB_BRANCH_IN_USE');
    expect(codeOf(await del(`/branches/${noida.branch.id}`).expect(409))).toBe('BRANCH_IN_USE');
    await del(`/sub-branches/${delhi.subBranch.id}`, admin).expect(403);
    await del(`/sub-branches/${delhi.subBranch.id}`).expect(200);
  });

  it('does not move a sub-branch with people to another branch', async () => {
    expect(codeOf(await patch(`/sub-branches/${noida.subBranch.id}`, { branchId: delhi.branch.id }).expect(409))).toBe('SUB_BRANCH_IN_USE');
    await patch(`/sub-branches/${delhi.subBranch.id}`, { branchId: noida.branch.id }).expect(200);
    await patch(`/sub-branches/${noida.subBranch.id}`, { branchId: newId() }).expect(422);
    expect(String((await SubBranchModel.findById(noida.subBranch.id).lean())!.branchId)).toBe(noida.branch.id);
  });

  it('keeps a person in one team, of their own branch', async () => {
    expect(codeOf(await patch(`/teams/${delhi.team.id}`, { memberIds: [worker.id] }).expect(409))).toBe('TEAM_MEMBER_INVALID');
    expect((await patch(`/teams/${noida.team.id}`, { subBranchId: delhi.subBranch.id }).expect(422)).body.errors[0].field).toBe('subBranchId');
    await patch(`/teams/${noida.team.id}`, { memberIds: [worker.id], leadId: worker.id }).expect(200);
    expect(await teamOf(worker.id)).toBe(noida.team.id);
    const second = await request(app).post('/api/v1/teams').set(admin.header).send({ branchId: noida.branch.id, name: 'Second', memberIds: [worker.id] }).expect(409);
    expect(codeOf(second)).toBe('TEAM_MEMBER_ELSEWHERE');
    expect(codeOf(await patch(`/teams/${noida.team.id}`, { active: false }).expect(409))).toBe('TEAM_HAS_MEMBERS');
    // Moving the team would leave its member in another branch.
    expect(codeOf(await patch(`/teams/${noida.team.id}`, { branchId: delhi.branch.id }).expect(409))).toBe('TEAM_MEMBER_INVALID');

    // Moving the person to another branch takes them out of the team everywhere.
    const employee = (await EmployeeModel.findOne({ userId: worker.id }))!;
    await patch(`/employees/${employee.id}`, { branchId: delhi.branch.id }).expect(200);
    expect(await teamOf(worker.id)).toBe('');
    expect(await TeamModel.findById(noida.team.id).lean()).toMatchObject({ memberIds: [] });
    expect((await TeamModel.findById(noida.team.id).lean())!.leadId).toBeUndefined();
    expect(await UserModel.findById(worker.id).lean()).toMatchObject({ branchId: delhi.branch._id });
    expect((await EmployeeModel.findById(employee.id).lean())!.subBranchId).toBeUndefined();
  });

  it('keeps a team that has jobs, so the job history keeps its name', async () => {
    await ServiceRequestModel.create({ number: 'S1', customerId: newId(), serviceId: newId(), source: 'ADMIN', createdBy: admin.id, addressSnapshot: { line1: 'A', city: 'N', state: 'UP', pinCode: '201301' }, status: 'CLOSED', assigneeType: 'TEAM', assigneeId: noida.team._id });
    expect(codeOf(await del(`/teams/${noida.team.id}`).expect(409))).toBe('TEAM_IN_USE');
    await del(`/teams/${delhi.team.id}`).expect(200);
  });

  it('lets a branch manager change only the own branch', async () => {
    const manager = await signedIn('BRANCH_MANAGER', { branchId: noida.branch._id });
    await patch(`/branches/${delhi.branch.id}`, { name: 'Mine' }, manager).expect(403);
    await patch(`/teams/${delhi.team.id}`, { name: 'Mine' }, manager).expect(403);
    await patch(`/teams/${noida.team.id}`, { branchId: delhi.branch.id }, manager).expect(403);
    await patch(`/teams/${noida.team.id}`, { name: 'Morning team' }, manager).expect(200);
    await request(app).post('/api/v1/branches').set(manager.header).send({ name: 'New', code: 'NEW' }).expect(403);
  });
});
