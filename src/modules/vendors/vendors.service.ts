import { VendorModel, VendorTechnicianModel } from './vendors.model';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { Types } from 'mongoose';
import { NotFoundError, ForbiddenError, ConflictError } from '../../lib/errors';
import { UserModel } from '../users/users.model';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { AccessTokenPayload } from '../../lib/jwt';
import { DataScope } from '../users/users.types';

interface ListParams {
  page: number;
  limit: number;
  pinCode?: string;
  active?: boolean;
  blacklisted?: boolean;
  q?: string;
}

export async function listVendors(params: ListParams, scope: DataScope, user: AccessTokenPayload) {
  const filter: Record<string, unknown> = {};
  if (params.pinCode) filter['serviceAreas.pinCodes'] = params.pinCode;
  if (params.active !== undefined) filter.active = params.active;
  if (params.blacklisted !== undefined) filter.blacklisted = params.blacklisted;
  if (params.q) filter.companyName = { $regex: params.q, $options: 'i' };
  // VENDOR_OWNER/VENDOR_MANAGER (dataScope 'VENDOR') only ever see their own
  // company, never the full vendor directory.
  if (scope === 'VENDOR') filter._id = user.vendorId ?? null;

  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    VendorModel.find(filter).skip(skip).limit(params.limit).sort({ createdAt: -1 }),
    VendorModel.countDocuments(filter),
  ]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

// Same shape as employees.service.ts's assertEmployeeAccessInScope — a
// VENDOR_OWNER/VENDOR_MANAGER may only touch their own vendor record.
export async function assertVendorAccessInScope(vendorId: string, scope: DataScope, user: AccessTokenPayload): Promise<void> {
  if (scope === 'ALL') return;
  if (scope === 'VENDOR') {
    if (!user.vendorId || user.vendorId !== vendorId) throw new NotFoundError('Vendor not found');
    return;
  }
  throw new ForbiddenError(`Role ${user.role} is not permitted to access vendor records`);
}

export async function getVendor(id: string) {
  const vendor = await VendorModel.findById(id);
  if (!vendor) throw new NotFoundError('Vendor not found');
  return vendor;
}

export async function createVendor(data: Record<string, unknown>) {
  return VendorModel.create(data);
}

export async function updateVendor(id: string, data: Record<string, unknown>) {
  const vendor = await VendorModel.findByIdAndUpdate(id, data, { new: true, runValidators: true });
  if (!vendor) throw new NotFoundError('Vendor not found');
  return vendor;
}

export async function deleteVendor(id: string) {
  const vendor = await VendorModel.findByIdAndDelete(id);
  if (!vendor) throw new NotFoundError('Vendor not found');
}

export async function setBlacklistStatus(id: string, blacklisted: boolean, reason?: string) {
  const vendor = await VendorModel.findByIdAndUpdate(
    id,
    { blacklisted, blacklistReason: blacklisted ? reason : undefined },
    { new: true }
  );
  if (!vendor) throw new NotFoundError('Vendor not found');
  return vendor;
}

export async function listVendorTechnicians(vendorId: string) {
  return VendorTechnicianModel.find({ vendorId }).populate('userId', 'name mobile email');
}

// Vendor-mobile's own-profile screen for VENDOR_TECHNICIAN — mirrors
// employees.service.ts's getOwnEmployee, since a vendor technician has no
// Employee record at all (they're a VendorTechnician instead).
export async function getOwnVendorTechnician(userId: string) {
  const technician = await VendorTechnicianModel.findOne({ userId })
    .populate('userId', 'name mobile email')
    .populate('vendorId', 'companyName');
  if (!technician) throw new NotFoundError('No vendor technician record linked to this account');
  return technician;
}

export async function createVendorTechnician(data: Record<string, unknown>) {
  return VendorTechnicianModel.create(data);
}

// Adds a technician to a vendor's team from the vendor app. A brand-new
// number gets a VENDOR_TECHNICIAN login (they sign in with OTP); an existing
// technician account with no vendor, or already this vendor's, is linked.
// Any other existing account (a customer, staff, another vendor's
// technician) is refused rather than silently converted.
export async function inviteVendorTechnician(vendorId: string, input: { name: string; mobile: string; skills: string[] }) {
  const vendor = await VendorModel.findById(vendorId).select('active blacklisted');
  if (!vendor) throw new NotFoundError('Vendor not found');
  if (vendor.blacklisted || vendor.active === false) throw new ConflictError('This vendor account is not active');

  let user = await UserModel.findOne({ mobile: input.mobile });
  if (user) {
    const sameVendor = user.vendorId?.toString() === vendorId;
    if (user.role !== 'VENDOR_TECHNICIAN' || (user.vendorId && !sameVendor)) {
      throw new ConflictError('This mobile number is already registered with another account. Contact CityCalls support.', 'MOBILE_IN_USE');
    }
    if (user.status !== 'ACTIVE') throw new ConflictError('This technician account is not active. Contact CityCalls support.', 'USER_INACTIVE');
    if (!user.vendorId) {
      user.vendorId = new Types.ObjectId(vendorId);
      await user.save();
    }
  } else {
    user = await UserModel.create({
      name: input.name,
      mobile: input.mobile,
      passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12),
      role: 'VENDOR_TECHNICIAN',
      status: 'ACTIVE',
      vendorId,
    });
  }

  const existing = await VendorTechnicianModel.findOne({ userId: user._id });
  if (existing && existing.vendorId.toString() !== vendorId) {
    throw new ConflictError('This technician belongs to another vendor.', 'MOBILE_IN_USE');
  }
  await VendorTechnicianModel.updateOne(
    { userId: user._id },
    { $set: { vendorId, active: true, ...(input.skills.length ? { skills: input.skills } : {}) } },
    { upsert: true },
  );
  return VendorTechnicianModel.findOne({ userId: user._id }).populate('userId', 'name mobile');
}

export async function updateVendorTechnician(vendorId: string, technicianId: string, input: { active?: boolean; skills?: string[] }) {
  if (!Types.ObjectId.isValid(technicianId)) throw new NotFoundError('Technician not found');
  const updated = await VendorTechnicianModel.findOneAndUpdate(
    { _id: technicianId, vendorId },
    { $set: input },
    { new: true },
  ).populate('userId', 'name mobile');
  if (!updated) throw new NotFoundError('Technician not found');
  return updated;
}


export interface VendorPerformance {
  vendorId: string;
  total: number;
  active: number;
  completed: number;
  declined: number;
  completedLast30: number;
  lastJobAt?: Date;
}

/** Job counts per vendor for the admin directory (office staff only). */
export async function getVendorPerformance(user: AccessTokenPayload): Promise<VendorPerformance[]> {
  if (user.role.startsWith('VENDOR_')) throw new ForbiddenError('Only office staff can compare vendors');
  const { ServiceRequestModel } = await import('../service-requests/serviceRequests.model');
  const since = new Date(Date.now() - 30 * 86_400_000);
  const done = ['PAID', 'CLOSED'];
  const closed = [...done, 'CANCELLED', 'REASSIGNMENT_REQUIRED'];
  const rows = await ServiceRequestModel.aggregate<VendorPerformance & { _id: Types.ObjectId }>([
    { $match: { assigneeType: 'VENDOR', assigneeId: { $ne: null } } },
    {
      $group: {
        _id: '$assigneeId',
        total: { $sum: 1 },
        active: { $sum: { $cond: [{ $in: ['$status', closed] }, 0, 1] } },
        completed: { $sum: { $cond: [{ $in: ['$status', done] }, 1, 0] } },
        declined: { $sum: { $cond: [{ $eq: ['$status', 'REASSIGNMENT_REQUIRED'] }, 1, 0] } },
        completedLast30: { $sum: { $cond: [{ $and: [{ $in: ['$status', done] }, { $gte: ['$updatedAt', since] }] }, 1, 0] } },
        lastJobAt: { $max: '$createdAt' },
      },
    },
  ]);
  return rows.map(({ _id, ...r }) => ({ ...r, vendorId: _id.toString() }));
}
