import { Response, NextFunction } from 'express';
import * as vendorService from './vendors.service';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { UnauthorizedError, ForbiddenError } from '../../lib/errors';
import { menuGrantScope } from '../../lib/menuGrants';
import { getDataScope } from '../../lib/permissionCache';
import { VENDOR_ROLES } from '../users/mobile';

/** The signed-in person, as far as vendors are concerned. */
function actorOf(req: ScopedRequest): vendorService.VendorActor {
  if (!req.user || !req.scope) throw new UnauthorizedError();
  const office = !VENDOR_ROLES.includes(req.user.role);
  const mayApproveBank = office && !!(getDataScope(req.user.role, 'vendors', 'approveBank') ?? menuGrantScope(req.menuAccess, 'vendors', 'approveBank'));
  return { user: req.user, office, mayApproveBank };
}

// Blacklisting/deleting a vendor is an administrative action a vendor must
// never be able to direct at itself, regardless of scope match — distinct
// from updateVendor (editing your own profile), which is legitimate
// self-service VENDOR_OWNER/VENDOR_MANAGER already have 'edit' for.
function assertAdminOnly(req: ScopedRequest): void {
  if (!actorOf(req).office || req.scope !== 'ALL') {
    throw new ForbiddenError('Only platform admins can perform this action');
  }
}

const jobsLeft = (n: number) => (n ? ` ${n} open job${n === 1 ? ' is' : 's are'} still with them: please give ${n === 1 ? 'it' : 'them'} to someone else.` : '');

export async function getOwnVendorTechnicianHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const technician = await vendorService.getOwnVendorTechnician(req.user.sub);
    sendSuccess(res, technician, 'Vendor technician profile fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function listVendorsHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const { items, meta } = await vendorService.listVendors(req.query as never, req.scope, req.user);
    sendSuccess(res, items, 'Vendors fetched successfully', meta);
  } catch (err) {
    next(err);
  }
}

export async function getVendorHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await vendorService.assertVendorAccessInScope(id, req.scope, req.user, 'READ');
    sendSuccess(res, await vendorService.getVendor(id, req.user), 'Vendor fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function createVendorHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    assertAdminOnly(req);
    const vendor = await vendorService.createVendor(req.body, actorOf(req));
    sendSuccess(res, vendor, req.body.ownerLogin ? 'Vendor created. The owner can sign in to the Vendor app with OTP on their number.' : 'Vendor created successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function updateVendorHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await vendorService.assertVendorAccessInScope(id, req.scope, req.user);
    const { vendor, bank, openJobs } = await vendorService.updateVendor(id, req.body, actorOf(req));
    sendSuccess(res, vendor, `Vendor updated successfully.${bank === 'PENDING' ? ' The new bank details wait for approval by finance.' : ''}${jobsLeft(openJobs)}`);
  } catch (err) {
    next(err);
  }
}

export async function setBlacklistHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    assertAdminOnly(req);
    const { blacklisted, blacklistReason } = req.body as { blacklisted: boolean; blacklistReason?: string };
    const vendor = await vendorService.setBlacklistStatus(paramAsString(req.params.id), blacklisted, blacklistReason, req.user!);
    sendSuccess(res, vendor, 'Vendor blacklist status updated successfully');
  } catch (err) {
    next(err);
  }
}

export async function deleteVendorHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    assertAdminOnly(req);
    await vendorService.deleteVendor(paramAsString(req.params.id), req.user!);
    sendSuccess(res, null, 'Vendor deleted successfully');
  } catch (err) {
    next(err);
  }
}

export async function listVendorTechniciansHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await vendorService.assertVendorAccessInScope(id, req.scope, req.user, 'READ');
    sendSuccess(res, await vendorService.listVendorTechnicians(id), 'Vendor technicians fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function inviteVendorTechnicianHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await vendorService.assertVendorAccessInScope(id, req.scope, req.user);
    const technician = await vendorService.inviteVendorTechnician(id, req.body, actorOf(req));
    sendSuccess(res, technician, 'Technician added. They can sign in with OTP on this number.', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function updateVendorTechnicianHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await vendorService.assertVendorAccessInScope(id, req.scope, req.user);
    const { technician, openJobs } = await vendorService.updateVendorTechnician(id, paramAsString(req.params.technicianId), req.body, actorOf(req));
    sendSuccess(res, technician, `Technician updated.${jobsLeft(openJobs)}`);
  } catch (err) {
    next(err);
  }
}

export async function reviewTechnicianPaperHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    assertAdminOnly(req);
    sendSuccess(res, await vendorService.reviewTechnicianPaper(paramAsString(req.params.id), paramAsString(req.params.technicianId), req.body, req.user!), 'Saved');
  } catch (err) {
    next(err);
  }
}

export async function createVendorTechnicianHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user || !req.scope) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    await vendorService.assertVendorAccessInScope(id, req.scope, req.user);
    const technician = await vendorService.createVendorTechnician(id, req.body, actorOf(req));
    sendSuccess(res, technician, 'Vendor technician added successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function vendorPerformanceHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    sendSuccess(res, await vendorService.getVendorPerformance(req.user), 'Vendor performance fetched');
  } catch (err) {
    next(err);
  }
}
