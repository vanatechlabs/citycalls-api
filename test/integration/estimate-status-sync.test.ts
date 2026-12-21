import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MasterModel } from '../../src/modules/config/master.model';
import { StatusTransitionModel } from '../../src/modules/config/statusTransition.model';
import { ServiceModel } from '../../src/modules/catalog/catalog.model';
import { CustomerModel } from '../../src/modules/customers/customers.model';
import { BranchModel } from '../../src/modules/organization/organization.model';
import { ServiceRequestModel } from '../../src/modules/service-requests/serviceRequests.model';
import { EstimateModel } from '../../src/modules/finance/estimates.model';
import { EstimateSyncModel, recoverEstimateStatus } from '../../src/modules/finance/estimateSync';
import { quoteService } from '../../src/modules/catalog/servicePricing';
import { loadStatusEngineCache } from '../../src/lib/statusEngine';
import { AccessTokenPayload } from '../../src/lib/jwt';

jest.mock('../../src/lib/notifications', () => ({ trigger: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/jobNotifications', () => ({ notifyJobAssignee: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/realtime', () => ({ emitServiceRequestStatusChanged: jest.fn(), emitServiceRequestAssigned: jest.fn(), emitGateAccessChanged: jest.fn(), emitTechnicianLocationUpdated: jest.fn(), emitNotificationNew: jest.fn() }));

// The real status matrix (no statusEngine mock): the estimate steps belong to
// field roles only, exactly as on the live server. The job must still follow
// its estimate, which used to fail forever with "Role SUPER_ADMIN is not
// permitted to move SERVICE_REQUEST from INSPECTION_COMPLETED to ESTIMATE_PENDING".
describe('A job follows its estimate under the real status matrix', () => {
  jest.setTimeout(120000);
  let db: MongoMemoryReplSet;
  const FIELD_ROLES = ['EMPLOYEE', 'TECHNICIAN', 'VENDOR_TECHNICIAN'];
  const technician: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'TECHNICIAN' };

  beforeAll(async () => {
    db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(db.getUri());
    await Promise.all([ServiceRequestModel.init(), EstimateModel.init(), EstimateSyncModel.init()]);
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });

  it('moves the job from inspection to awaiting the customer, and still refuses moves the matrix lacks', async () => {
    await StatusTransitionModel.create([
      { entityType: 'SERVICE_REQUEST', fromStatus: 'INSPECTION_COMPLETED', toStatus: 'ESTIMATE_PENDING', allowedRoles: FIELD_ROLES },
      { entityType: 'SERVICE_REQUEST', fromStatus: 'ESTIMATE_PENDING', toStatus: 'ESTIMATE_SHARED', allowedRoles: [...FIELD_ROLES, 'BRANCH_MANAGER', 'FINANCE_EXECUTIVE'] },
      { entityType: 'SERVICE_REQUEST', fromStatus: 'ESTIMATE_SHARED', toStatus: 'AWAITING_CUSTOMER_APPROVAL', allowedRoles: [...FIELD_ROLES, 'BRANCH_MANAGER', 'FINANCE_EXECUTIVE'] },
    ]);
    await loadStatusEngineCache();

    const category = await MasterModel.create({ masterType: 'SERVICE_CATEGORY', key: 'HOME_APPLIANCES', label: 'Home Appliances' });
    const branch = await BranchModel.create({ name: 'Branch', code: 'SYNC', active: true, coverage: { pinCodes: ['110001'] }, serviceCategoryIds: [category._id], registeredAddress: { state: 'Delhi' } });
    const repair = await ServiceModel.create({ name: 'Washing machine repair', categoryId: category._id, active: true, pricing: { basePrice: 249, mode: 'ESTIMATE' } });
    const customer = await CustomerModel.create({ name: 'Customer', contacts: [{ mobile: '9000000001', isPrimary: true }] });
    const job = await ServiceRequestModel.create({
      number: 'SR-SYNC-1', customerId: customer._id, branchId: branch._id, serviceId: repair._id, source: 'CUSTOMER_APP',
      addressSnapshot: { line1: 'Test', city: 'Delhi', state: 'Delhi', pinCode: '110001', country: 'India' },
      createdBy: technician.sub, status: 'INSPECTION_COMPLETED', bookingPrice: await quoteService(repair),
    });
    const estimate = await EstimateModel.create({
      number: 'EST-SYNC-1', customerId: customer._id, branchId: branch._id, serviceRequestId: job._id, financialYear: '2026-27',
      items: [{ description: 'Service charge', qty: 1, unitPrice: 249, lineTotal: 249 }], subtotal: 249, total: 249, status: 'SHARED',
    });
    await EstimateSyncModel.create({ estimateId: estimate._id, actor: technician });

    await recoverEstimateStatus(estimate.id);

    const task = await EstimateSyncModel.findOne({ estimateId: estimate._id }).lean();
    expect(task?.lastError).toBeUndefined();
    expect(task?.completedAt).toBeDefined();
    expect((await ServiceRequestModel.findById(job._id).lean())?.status).toBe('AWAITING_CUSTOMER_APPROVAL');

    // A move missing from the matrix is still refused, system step or not.
    const other = await ServiceRequestModel.create({
      number: 'SR-SYNC-2', customerId: customer._id, branchId: branch._id, serviceId: repair._id, source: 'CUSTOMER_APP',
      addressSnapshot: { line1: 'Test', city: 'Delhi', state: 'Delhi', pinCode: '110001', country: 'India' },
      createdBy: technician.sub, status: 'TECHNICIAN_ARRIVED', bookingPrice: await quoteService(repair),
    });
    const early = await EstimateModel.create({
      number: 'EST-SYNC-2', customerId: customer._id, branchId: branch._id, serviceRequestId: other._id, financialYear: '2026-27',
      items: [{ description: 'Service charge', qty: 1, unitPrice: 249, lineTotal: 249 }], subtotal: 249, total: 249, status: 'SHARED',
    });
    await EstimateSyncModel.create({ estimateId: early._id, actor: technician });
    await recoverEstimateStatus(early.id);
    expect((await EstimateSyncModel.findOne({ estimateId: early._id }).lean())?.lastError).toMatch(/TECHNICIAN_ARRIVED/);
    expect((await ServiceRequestModel.findById(other._id).lean())?.status).toBe('TECHNICIAN_ARRIVED');
  });
});
