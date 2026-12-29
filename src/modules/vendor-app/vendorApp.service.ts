import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { Types } from 'mongoose';
import { FieldLocationModel, VendorSignupModel, VendorAppConfigModel, IVendorAppBanner, VendorGraphicsMode, VendorThemeMode } from './vendorApp.model';
import { getPublicStorefront, phoneGraphics } from '../customer-app/storefront/storefront.service';
import type { SceneClip, ThemeGraphics } from '../customer-app/storefront/themeGraphics';
import { getOrCreateVendorAppConfig, refreshVendorAppConfigCache } from './vendorAppConfig';
import { EmployeeModel } from '../employees/employees.model';
import { VendorModel, VendorTechnicianModel, KYC_ITEMS, KycItem, KycStatus } from '../vendors/vendors.model';
import { UserModel } from '../users/users.model';
import { TeamModel, BranchModel, SubBranchModel } from '../organization/organization.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { ServiceModel } from '../catalog/catalog.model';
import { MasterModel } from '../config/master.model';
import { CustomerProductModel } from '../customers/customers.model';
import { HappyCallModel } from '../follow-up/happyCalls.model';
import { FileModel } from '../files/files.model';
import { NotFoundError, ConflictError, ForbiddenError } from '../../lib/errors';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { AccessTokenPayload } from '../../lib/jwt';
import { DataScope } from '../users/users.types';
import { addressPoint, distanceMeters, LatLng } from '../../lib/geoDistance';
import { indiaDayRange } from '../../lib/indiaDate';
import { isFieldRole } from '../../lib/ownFieldScope';
import { acceptWindowMinutes } from '../../lib/jobAcceptance';

/** Files of this entity type are KYC proofs: never listed by the public /files endpoint. */
export const VENDOR_KYC_ENTITY = 'VENDOR_KYC';

// Statuses where a job is still on someone's plate (not closed, cancelled or
// waiting for the office). Used for "load" in the live panel and suggestions.
const OPEN_FIELD_STATUSES = [
  'ASSIGNED_TO_TEAM', 'ASSIGNED_TO_EMPLOYEE', 'ASSIGNED_TO_VENDOR', 'ACCEPTED', 'APPOINTMENT_SCHEDULED', 'RESCHEDULED',
  'TECHNICIAN_EN_ROUTE', 'TECHNICIAN_ARRIVED', 'INSPECTION_STARTED', 'INSPECTION_COMPLETED', 'ESTIMATE_PENDING',
  'ESTIMATE_SHARED', 'AWAITING_CUSTOMER_APPROVAL', 'ESTIMATE_APPROVED', 'PARTS_PENDING', 'WORK_STARTED',
  'WORK_IN_PROGRESS', 'ON_HOLD', 'CUSTOMER_UNAVAILABLE',
];
const ON_SITE_STATUSES = [
  'TECHNICIAN_ARRIVED', 'INSPECTION_STARTED', 'INSPECTION_COMPLETED', 'ESTIMATE_PENDING', 'ESTIMATE_SHARED',
  'AWAITING_CUSTOMER_APPROVAL', 'ESTIMATE_APPROVED', 'WORK_STARTED', 'WORK_IN_PROGRESS',
];
const DONE_STATUSES = ['SERVICE_COMPLETED', 'CUSTOMER_CONFIRMATION_PENDING', 'PAYMENT_PENDING', 'PARTIALLY_PAID', 'PAID', 'FOLLOW_UP_PENDING', 'HAPPY_CALL_PENDING', 'CLOSED'];

/** A location older than this is shown as "last seen", not used for distance. */
const FRESH_LOCATION_MS = 12 * 60 * 60 * 1000;
// "Live" on the Live Technicians map: the app sends a fix every few minutes
// while it is open, so anything older is shown as an old position.
const LIVE_LOCATION_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const ids = (values: unknown[]) => values.map((v) => String(v));
const km = (m: number) => Math.round(m / 100) / 10;

// ─── Last known location ────────────────────────────────────────────────────

/**
 * Latest known spot of a field user. `recordedAt` is when the phone took the
 * fix (kept within the last day and never in the future); a fix older than
 * the one already saved is ignored, so a late, stale ping can't move the
 * technician back on the live map.
 */
export async function saveFieldLocation(userId: string, geo: LatLng, serviceRequestId?: string, recordedAt?: Date) {
  const now = Date.now();
  const at = recordedAt && Number.isFinite(recordedAt.getTime())
    ? new Date(Math.min(now, Math.max(now - DAY_MS, recordedAt.getTime())))
    : new Date(now);
  try {
    await FieldLocationModel.updateOne(
      { userId, $or: [{ at: { $lte: at } }, { at: { $exists: false } }] },
      { $set: { geo: { lat: geo.lat, lng: geo.lng }, at, ...(serviceRequestId ? { serviceRequestId } : {}) }, ...(!serviceRequestId ? { $unset: { serviceRequestId: 1 } } : {}) },
      { upsert: true },
    );
  } catch (error) {
    // A newer fix is already saved (the upsert hit the unique userId): keep it.
    if ((error as { code?: number }).code !== 11000) throw error;
  }
}

/** "I'm on duty here" from the field app (open, resume, every few minutes). Field roles only. */
export async function recordOwnLocation(user: AccessTokenPayload, geo: LatLng & { recordedAt?: string }) {
  if (!isFieldRole(user.role)) throw new ForbiddenError('Only field staff share a location');
  await saveFieldLocation(user.sub, geo, undefined, geo.recordedAt ? new Date(geo.recordedAt) : undefined);
  return { saved: true };
}

// ─── Ratings (customer feedback → HappyCall.customerSatisfaction) ───────────

export async function assigneeRatings(assigneeType: 'EMPLOYEE' | 'VENDOR', assigneeIds: string[]) {
  const result = new Map<string, { avg: number; count: number }>();
  if (!assigneeIds.length) return result;
  const rows = await HappyCallModel.aggregate<{ _id: Types.ObjectId; avg: number; count: number }>([
    { $match: { customerSatisfaction: { $gte: 1 } } },
    { $lookup: { from: 'servicerequests', localField: 'serviceRequestId', foreignField: '_id', as: 'sr', pipeline: [{ $project: { assigneeType: 1, assigneeId: 1 } }] } },
    { $unwind: '$sr' },
    { $match: { 'sr.assigneeType': assigneeType, 'sr.assigneeId': { $in: assigneeIds.map((id) => new Types.ObjectId(id)) } } },
    { $group: { _id: '$sr.assigneeId', avg: { $avg: '$customerSatisfaction' }, count: { $sum: 1 } } },
  ]);
  for (const r of rows) result.set(r._id.toString(), { avg: Math.round(r.avg * 10) / 10, count: r.count });
  return result;
}

// ─── Live technicians panel ─────────────────────────────────────────────────

type LiveState = 'TRAVELLING' | 'ON_SITE' | 'BUSY' | 'FREE' | 'OFF_TODAY' | 'NOT_SIGNED_IN';

export async function listLiveTechnicians(params: { branchId?: string }, scope: DataScope, user: AccessTokenPayload) {
  const branchId = scope === 'BRANCH' || scope === 'SUB_BRANCH' ? user.branchId : params.branchId;
  const now = new Date();
  const { start, end } = indiaDayRange(now);
  const weekday = new Date(start.getTime() + 5.5 * 3600_000).getUTCDay();

  const [employees, technicians] = await Promise.all([
    EmployeeModel.find({ active: true, ...(branchId ? { branchId } : {}), ...(scope === 'SUB_BRANCH' && user.subBranchId ? { subBranchId: user.subBranchId } : {}) })
      .populate<{ userId: { _id: Types.ObjectId; name: string; mobile: string; status: string; lastLoginAt?: Date } | null }>('userId', 'name mobile status lastLoginAt')
      .lean(),
    VendorTechnicianModel.find({ active: true })
      .populate<{ userId: { _id: Types.ObjectId; name: string; mobile: string; status: string; lastLoginAt?: Date; fcmTokens?: string[] } | null }>('userId', 'name mobile status lastLoginAt fcmTokens')
      .populate<{ vendorId: { _id: Types.ObjectId; companyName: string; active: boolean; blacklisted: boolean } | null }>('vendorId', 'companyName active blacklisted')
      .lean(),
  ]);
  const liveTechs = technicians.filter((t) => t.userId && t.vendorId && t.vendorId.active && !t.vendorId.blacklisted);
  const userIds = [...employees.map((e) => e.userId?._id), ...liveTechs.map((t) => t.userId!._id)].filter(Boolean) as Types.ObjectId[];

  const [locations, jobs] = await Promise.all([
    FieldLocationModel.find({ userId: { $in: userIds } }).lean(),
    ServiceRequestModel.find({
      $and: [
        { $or: [
          { assigneeType: 'EMPLOYEE', assigneeId: { $in: employees.map((e) => e._id) } },
          { assigneeType: 'VENDOR', vendorTechnicianUserId: { $in: liveTechs.map((t) => t.userId!._id) } },
        ] },
        { $or: [
          { status: { $in: OPEN_FIELD_STATUSES } },
          { scheduledDate: { $gte: start, $lt: end } },
          { updatedAt: { $gte: start, $lt: end }, status: { $in: DONE_STATUSES } },
        ] },
      ],
    }).select('number status assigneeType assigneeId vendorTechnicianUserId scheduledDate scheduledSlot addressSnapshot.city addressSnapshot.pinCode addressSnapshot.line2 updatedAt').lean(),
  ]);
  const locationOf = new Map(locations.map((l) => [l.userId.toString(), l]));

  const rowFor = (input: {
    kind: 'EMPLOYEE' | 'VENDOR_TECHNICIAN'; id: string; userId: string; name: string; mobile: string; userStatus: string;
    lastLoginAt?: Date; company?: string; vendorId?: string; branchId?: string; subBranchId?: string; availableToday: boolean;
    jobs: typeof jobs;
  }) => {
    const loc = locationOf.get(input.userId);
    const open = input.jobs.filter((j) => OPEN_FIELD_STATUSES.includes(j.status));
    const today = input.jobs.filter((j) => (j.scheduledDate && j.scheduledDate >= start && j.scheduledDate < end) || (DONE_STATUSES.includes(j.status) && j.updatedAt >= start));
    const doneToday = input.jobs.filter((j) => DONE_STATUSES.includes(j.status) && j.updatedAt >= start).length;
    const current = open.find((j) => j.status === 'TECHNICIAN_EN_ROUTE') ?? open.find((j) => ON_SITE_STATUSES.includes(j.status));
    let state: LiveState;
    if (!input.lastLoginAt) state = 'NOT_SIGNED_IN';
    else if (current?.status === 'TECHNICIAN_EN_ROUTE') state = 'TRAVELLING';
    else if (current) state = 'ON_SITE';
    else if (!input.availableToday) state = 'OFF_TODAY';
    else if (open.length) state = 'BUSY';
    else state = 'FREE';
    return {
      kind: input.kind,
      id: input.id,
      userId: input.userId,
      name: input.name,
      mobile: input.mobile,
      company: input.company,
      vendorId: input.vendorId,
      branchId: input.branchId,
      subBranchId: input.subBranchId,
      accountActive: input.userStatus === 'ACTIVE',
      signedIn: !!input.lastLoginAt,
      lastLoginAt: input.lastLoginAt ?? null,
      state,
      location: loc ? { lat: loc.geo.lat, lng: loc.geo.lng, at: loc.at, fresh: now.getTime() - loc.at.getTime() < LIVE_LOCATION_MS } : null,
      openJobs: open.length,
      todayJobs: today.length,
      doneToday,
      currentJob: current ? {
        id: current._id.toString(), number: current.number, status: current.status,
        area: [current.addressSnapshot?.line2, current.addressSnapshot?.city].filter(Boolean).join(', '),
      } : null,
    };
  };

  const rows = [
    ...employees.filter((e) => e.userId).map((e) => rowFor({
      kind: 'EMPLOYEE', id: e._id.toString(), userId: e.userId!._id.toString(), name: e.userId!.name, mobile: e.userId!.mobile,
      userStatus: e.userId!.status, lastLoginAt: e.userId!.lastLoginAt, branchId: e.branchId?.toString(), subBranchId: e.subBranchId?.toString(),
      availableToday: (e.availability ?? []).find((a) => a.day === weekday)?.available !== false,
      jobs: jobs.filter((j) => j.assigneeType === 'EMPLOYEE' && j.assigneeId?.toString() === e._id.toString()),
    })),
    ...liveTechs.map((t) => rowFor({
      kind: 'VENDOR_TECHNICIAN', id: t._id.toString(), userId: t.userId!._id.toString(), name: t.userId!.name, mobile: t.userId!.mobile,
      userStatus: t.userId!.status, lastLoginAt: t.userId!.lastLoginAt, company: t.vendorId!.companyName, vendorId: t.vendorId!._id.toString(),
      availableToday: true,
      jobs: jobs.filter((j) => j.vendorTechnicianUserId?.toString() === t.userId!._id.toString()),
    })),
  ];
  const order: LiveState[] = ['TRAVELLING', 'ON_SITE', 'BUSY', 'FREE', 'OFF_TODAY', 'NOT_SIGNED_IN'];
  rows.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.name.localeCompare(b.name));
  const count = (s: LiveState) => rows.filter((r) => r.state === s).length;
  return {
    items: rows,
    summary: {
      total: rows.length,
      travelling: count('TRAVELLING'),
      onSite: count('ON_SITE'),
      busy: count('BUSY'),
      free: count('FREE'),
      offToday: count('OFF_TODAY'),
      notSignedIn: count('NOT_SIGNED_IN'),
      withLocation: rows.filter((r) => r.location?.fresh).length,
    },
    generatedAt: now,
  };
}

// ─── Dispatch suggestions ───────────────────────────────────────────────────

const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
function skillMatch(skills: string[], keywords: Set<string>): string | null {
  for (const skill of skills) {
    if (words(skill).some((w) => keywords.has(w))) return skill;
  }
  return null;
}

export async function getDispatchSuggestions(serviceRequestId: string, params: { branchId?: string }, scope: DataScope, user: AccessTokenPayload) {
  if (!Types.ObjectId.isValid(serviceRequestId)) throw new NotFoundError('Service request not found');
  const sr = await ServiceRequestModel.findById(serviceRequestId)
    .select('number status branchId subBranchId serviceId customerProductId addressSnapshot scheduledDate scheduledSlot assigneeType assigneeId')
    .lean();
  if (!sr) throw new NotFoundError('Service request not found');
  if ((scope === 'BRANCH' || scope === 'SUB_BRANCH') && sr.branchId && sr.branchId.toString() !== user.branchId) throw new NotFoundError('Service request not found');

  const branchId = params.branchId || sr.branchId?.toString() || (scope === 'BRANCH' || scope === 'SUB_BRANCH' ? user.branchId : undefined);
  const destination = addressPoint(sr.addressSnapshot);
  const pinCode = sr.addressSnapshot?.pinCode;
  const day = sr.scheduledDate ?? new Date();
  const { start, end } = indiaDayRange(day);
  const weekday = new Date(start.getTime() + 5.5 * 3600_000).getUTCDay();

  const [service, product] = await Promise.all([
    ServiceModel.findById(sr.serviceId).select('name categoryId').lean(),
    sr.customerProductId ? CustomerProductModel.findById(sr.customerProductId).select('brandId productTypeId').lean() : null,
  ]);
  const category = service?.categoryId ? await MasterModel.findById(service.categoryId).select('label').lean() : null;
  const productType = product?.productTypeId ? await MasterModel.findById(product.productTypeId).select('label').lean() : null;
  const keywords = new Set(words([service?.name, category?.label, productType?.label].filter(Boolean).join(' ')));

  // Employees of the branch (none until a branch is known).
  const employees = branchId
    ? await EmployeeModel.find({ branchId, active: true })
      .populate<{ userId: { _id: Types.ObjectId; name: string; mobile: string; status: string; lastLoginAt?: Date } | null }>('userId', 'name mobile status lastLoginAt')
      .lean()
    : [];
  const liveEmployees = employees.filter((e) => e.userId && e.userId.status === 'ACTIVE');

  const vendors = await VendorModel.find({ active: true, blacklisted: { $ne: true } })
    .select('companyName serviceAreas servicesOffered brandsHandled productTypesHandled skills kyc commissionRate commissionModel')
    .lean();
  const vendorTechs = await VendorTechnicianModel.find({ vendorId: { $in: vendors.map((v) => v._id) }, active: true }).select('userId vendorId').lean();

  const allUserIds = [...liveEmployees.map((e) => e.userId!._id), ...vendorTechs.map((t) => t.userId)];
  const [locations, employeeLoad, vendorLoad, employeeRatings, vendorRatings, teams] = await Promise.all([
    FieldLocationModel.find({ userId: { $in: allUserIds } }).lean(),
    ServiceRequestModel.aggregate<{ _id: Types.ObjectId; open: number; sameDay: number }>([
      { $match: { assigneeType: 'EMPLOYEE', assigneeId: { $in: liveEmployees.map((e) => e._id) }, status: { $in: OPEN_FIELD_STATUSES }, _id: { $ne: sr._id } } },
      { $group: { _id: '$assigneeId', open: { $sum: 1 }, sameDay: { $sum: { $cond: [{ $and: [{ $gte: ['$scheduledDate', start] }, { $lt: ['$scheduledDate', end] }] }, 1, 0] } } } },
    ]),
    ServiceRequestModel.aggregate<{ _id: Types.ObjectId; open: number }>([
      { $match: { assigneeType: 'VENDOR', assigneeId: { $in: vendors.map((v) => v._id) }, status: { $in: OPEN_FIELD_STATUSES }, _id: { $ne: sr._id } } },
      { $group: { _id: '$assigneeId', open: { $sum: 1 } } },
    ]),
    assigneeRatings('EMPLOYEE', ids(liveEmployees.map((e) => e._id))),
    assigneeRatings('VENDOR', ids(vendors.map((v) => v._id))),
    branchId ? TeamModel.find({ branchId, active: true }).lean() : Promise.resolve([]),
  ]);
  const now = Date.now();
  const freshLocation = new Map(locations.filter((l) => now - l.at.getTime() < FRESH_LOCATION_MS).map((l) => [l.userId.toString(), l]));
  const employeeLoadOf = new Map(employeeLoad.map((r) => [r._id.toString(), r]));
  const vendorLoadOf = new Map(vendorLoad.map((r) => [r._id.toString(), r.open]));

  const distanceTo = (userId: string): { km: number; at: Date } | null => {
    const loc = freshLocation.get(userId);
    if (!loc || !destination) return null;
    return { km: km(distanceMeters(loc.geo, destination)), at: loc.at };
  };
  const ratingBonus = (r?: { avg: number; count: number }) => (r && r.count >= 2 ? (r.avg - 3.5) * 8 : 0);

  const employeeSuggestions = liveEmployees.map((e) => {
    const id = e._id.toString();
    const load = employeeLoadOf.get(id);
    const capacity = Math.max(1, e.dailyCapacity || 5);
    const sameDay = load?.sameDay ?? 0;
    const off = (e.availability ?? []).find((a) => a.day === weekday)?.available === false;
    const distance = distanceTo(e.userId!._id.toString());
    const skill = skillMatch(e.skills ?? [], keywords);
    const rating = employeeRatings.get(id);
    const reasons: string[] = [];
    const warnings: string[] = [];
    let score = 60;
    if (distance) { score += Math.max(-30, 25 - distance.km * 2.5); reasons.push(`${distance.km} km away`); }
    if (skill) { score += 15; reasons.push(`Skill: ${skill}`); }
    score -= (sameDay / capacity) * 30;
    reasons.push(`${sameDay}/${capacity} jobs that day`);
    if (sameDay >= capacity) { score -= 25; warnings.push('Full that day'); }
    if (off) { score -= 45; warnings.push('Marked off that day'); }
    if (!e.userId!.lastLoginAt) { score -= 10; warnings.push('Not signed in to the app yet'); }
    if (rating) { score += ratingBonus(rating); reasons.push(`${rating.avg}★ (${rating.count})`); }
    if (sr.assigneeType === 'EMPLOYEE' && sr.assigneeId?.toString() === id) warnings.push('Already assigned');
    return {
      assigneeType: 'EMPLOYEE' as const, id, name: e.userId!.name, mobile: e.userId!.mobile,
      subBranchId: e.subBranchId?.toString(), teamId: e.teamId?.toString(),
      score: Math.round(score), distanceKm: distance?.km ?? null, locationAt: distance?.at ?? null,
      sameDayJobs: sameDay, openJobs: load?.open ?? 0, capacity, skillMatch: skill, available: !off,
      rating: rating ?? null, reasons, warnings,
    };
  }).sort((a, b) => b.score - a.score);

  const techsOf = new Map<string, string[]>();
  for (const t of vendorTechs) {
    const key = t.vendorId.toString();
    techsOf.set(key, [...(techsOf.get(key) ?? []), t.userId.toString()]);
  }
  const vendorSuggestions = vendors.map((v) => {
    const id = v._id.toString();
    const coversPin = !!pinCode && (v.serviceAreas?.pinCodes ?? []).includes(pinCode);
    const offersService = (v.servicesOffered ?? []).some((s) => s.toString() === sr.serviceId?.toString());
    const handlesBrand = !!product?.brandId && (v.brandsHandled ?? []).some((b) => b.toString() === product.brandId.toString());
    const skill = skillMatch(v.skills ?? [], keywords);
    const open = vendorLoadOf.get(id) ?? 0;
    const techIds = techsOf.get(id) ?? [];
    const nearest = techIds.map(distanceTo).filter((d): d is { km: number; at: Date } => !!d).sort((a, b) => a.km - b.km)[0] ?? null;
    const rating = vendorRatings.get(id);
    const verified = KYC_ITEMS.filter((item) => v.kyc?.[item]?.status === 'VERIFIED').length;
    const reasons: string[] = [];
    const warnings: string[] = [];
    let score = 40;
    if (coversPin) { score += 30; reasons.push(`Covers ${pinCode}`); } else { score -= 15; warnings.push(pinCode ? `Does not list ${pinCode}` : 'No PIN on this job'); }
    if (offersService) { score += 20; reasons.push('Offers this service'); }
    else if (skill) { score += 10; reasons.push(`Skill: ${skill}`); }
    if (handlesBrand) { score += 8; reasons.push('Handles this brand'); }
    if (nearest) { score += Math.max(-20, 20 - nearest.km * 2); reasons.push(`Technician ${nearest.km} km away`); }
    score -= Math.min(25, open * 3);
    reasons.push(`${open} open job${open === 1 ? '' : 's'}`);
    if (!techIds.length) warnings.push('No technicians added');
    if (rating) { score += ratingBonus(rating); reasons.push(`${rating.avg}★ (${rating.count})`); }
    if (verified < 2) warnings.push('KYC not verified');
    if (sr.assigneeType === 'VENDOR' && sr.assigneeId?.toString() === id) warnings.push('Already assigned');
    return {
      assigneeType: 'VENDOR' as const, id, name: v.companyName,
      score: Math.round(score), coversPin, offersService, handlesBrand, skillMatch: skill,
      openJobs: open, technicians: techIds.length, distanceKm: nearest?.km ?? null,
      rating: rating ?? null, kycVerified: verified, reasons, warnings,
    };
  }).sort((a, b) => b.score - a.score);

  const employeeByUser = new Map(employeeSuggestions.map((e) => [liveEmployees.find((x) => x._id.toString() === e.id)!.userId!._id.toString(), e]));
  const vendorById = new Map(vendorSuggestions.map((v) => [v.id, v]));
  const teamSuggestions = teams.map((t) => {
    const members = t.memberIds.map((m) => employeeByUser.get(m.toString())).filter((m): m is (typeof employeeSuggestions)[number] => !!m);
    const partnerVendors = (t.vendorIds ?? []).map((v) => vendorById.get(v.toString())).filter((v): v is (typeof vendorSuggestions)[number] => !!v);
    const best = [...members, ...partnerVendors].sort((a, b) => b.score - a.score)[0];
    const free = members.filter((m) => m.available && m.sameDayJobs < m.capacity).length;
    return {
      assigneeType: 'TEAM' as const, id: t._id.toString(), name: t.name, subBranchId: t.subBranchId?.toString(),
      leadId: t.leadId?.toString(),
      score: best ? best.score - 5 : 0,
      members: members.map((m) => ({ id: m.id, name: m.name, score: m.score, reasons: m.reasons, warnings: m.warnings })),
      vendors: partnerVendors.map((v) => ({ id: v.id, name: v.name, score: v.score, reasons: v.reasons, warnings: v.warnings })),
      reasons: [`${members.length} member${members.length === 1 ? '' : 's'}`, `${free} free that day`, ...(partnerVendors.length ? [`${partnerVendors.length} partner vendor${partnerVendors.length === 1 ? '' : 's'}`] : [])],
      warnings: members.length + partnerVendors.length === 0 ? ['No members yet'] : [],
      bestPick: best ? { assigneeType: best.assigneeType, id: best.id, name: best.name } : null,
    };
  }).sort((a, b) => b.score - a.score);

  return {
    serviceRequestId: sr._id.toString(),
    branchId: branchId ?? null,
    job: {
      number: sr.number,
      service: service?.name ?? null,
      pinCode: pinCode ?? null,
      hasMapPin: !!destination,
      scheduledDate: sr.scheduledDate ?? null,
      scheduledSlot: sr.scheduledSlot ?? null,
    },
    employees: employeeSuggestions,
    vendors: vendorSuggestions,
    teams: teamSuggestions,
    notes: [
      ...(!branchId ? ['Pick a branch to see employees and teams.'] : []),
      ...(!destination ? ['This address has no map pin, so distance is not used.'] : []),
    ],
  };
}

// ─── Vendor self-signup ─────────────────────────────────────────────────────

export interface VendorSignupInput {
  companyName: string;
  contactName: string;
  mobile: string;
  email?: string;
  city: string;
  pinCodes: string[];
  skills: string[];
  teamSize?: number;
  gst?: string;
  pan?: string;
  note?: string;
  website?: string; // honeypot — real people never fill it
}

export async function createVendorSignup(input: VendorSignupInput) {
  const config = await VendorAppConfigModel.findOne({ key: 'default' }).select('signupsOpen').lean();
  if (config && config.signupsOpen === false) throw new ConflictError('Partner sign-ups are closed right now. Please call CityCalls.', 'SIGNUPS_CLOSED');
  // Bots fill every field; pretend success so they learn nothing.
  if (input.website) return { received: true };
  if (await UserModel.exists({ mobile: input.mobile })) {
    throw new ConflictError('This number already has a CityCalls login. Sign in with OTP instead.', 'MOBILE_IN_USE');
  }
  if (await VendorSignupModel.exists({ mobile: input.mobile, status: 'PENDING' })) {
    throw new ConflictError('We already have your request. Our team will call you soon.', 'SIGNUP_PENDING');
  }
  const { website: _honeypot, ...data } = input;
  void _honeypot;
  try {
    await VendorSignupModel.create({ ...data, pinCodes: [...new Set(data.pinCodes)], skills: [...new Set(data.skills)] });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw new ConflictError('We already have your request. Our team will call you soon.', 'SIGNUP_PENDING');
    throw err;
  }
  return { received: true };
}

export async function listVendorSignups(params: { page: number; limit: number; status?: string; q?: string }) {
  const filter: Record<string, unknown> = {};
  if (params.status) filter.status = params.status;
  if (params.q) {
    const safe = params.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [{ companyName: { $regex: safe, $options: 'i' } }, { contactName: { $regex: safe, $options: 'i' } }, { mobile: { $regex: safe } }, { city: { $regex: safe, $options: 'i' } }];
  }
  const skip = (params.page - 1) * params.limit;
  const [items, total, pending] = await Promise.all([
    VendorSignupModel.find(filter).sort({ status: 1, createdAt: -1 }).skip(skip).limit(params.limit).populate('reviewedBy', 'name').lean(),
    VendorSignupModel.countDocuments(filter),
    VendorSignupModel.countDocuments({ status: 'PENDING' }),
  ]);
  return { items, meta: { ...buildPaginationMeta(params.page, params.limit, total), pending } };
}

export async function approveVendorSignup(id: string, input: { commissionRate?: number; note?: string }, actor: AccessTokenPayload) {
  if (!Types.ObjectId.isValid(id)) throw new NotFoundError('Request not found');
  const signup = await VendorSignupModel.findById(id);
  if (!signup) throw new NotFoundError('Request not found');
  if (signup.status !== 'PENDING') throw new ConflictError('This request was already reviewed', 'SIGNUP_REVIEWED');
  if (await UserModel.exists({ mobile: signup.mobile })) {
    throw new ConflictError('This number already has a login. Add them from Vendors instead.', 'MOBILE_IN_USE');
  }
  // Claim the request first so a double click cannot create two vendors.
  const claimed = await VendorSignupModel.findOneAndUpdate(
    { _id: id, status: 'PENDING' },
    { $set: { status: 'APPROVED', reviewedBy: actor.sub, reviewedAt: new Date(), reviewNote: input.note } },
    { new: true },
  );
  if (!claimed) throw new ConflictError('This request was already reviewed', 'SIGNUP_REVIEWED');

  let vendorId: Types.ObjectId | undefined;
  try {
    const vendor = await VendorModel.create({
      companyName: signup.companyName,
      contactPersons: [{ name: signup.contactName, mobile: signup.mobile, role: 'Owner', ...(signup.email ? { email: signup.email } : {}) }],
      serviceAreas: { pinCodes: signup.pinCodes },
      skills: signup.skills,
      ...(signup.gst ? { gst: signup.gst } : {}),
      ...(signup.pan ? { pan: signup.pan } : {}),
      commissionModel: 'FIXED',
      commissionRate: input.commissionRate ?? 0,
      active: true,
      signupId: signup._id,
    });
    vendorId = vendor._id as Types.ObjectId;
    await UserModel.create({
      name: signup.contactName,
      mobile: signup.mobile,
      ...(signup.email ? { email: signup.email } : {}),
      passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12),
      role: 'VENDOR_OWNER',
      status: 'ACTIVE',
      vendorId,
      createdBy: actor.sub,
    });
    await VendorSignupModel.updateOne({ _id: id }, { $set: { vendorId } });
    return { signup: { ...claimed.toObject(), vendorId }, vendorId: vendorId.toString() };
  } catch (err) {
    // Undo so the request can be approved again once the problem is fixed.
    if (vendorId) await VendorModel.deleteOne({ _id: vendorId });
    await VendorSignupModel.updateOne({ _id: id }, { $set: { status: 'PENDING' }, $unset: { reviewedBy: 1, reviewedAt: 1, reviewNote: 1 } });
    if ((err as { code?: number }).code === 11000) throw new ConflictError('This number already has a login. Add them from Vendors instead.', 'MOBILE_IN_USE');
    throw err;
  }
}

export async function rejectVendorSignup(id: string, note: string, actor: AccessTokenPayload) {
  if (!Types.ObjectId.isValid(id)) throw new NotFoundError('Request not found');
  const updated = await VendorSignupModel.findOneAndUpdate(
    { _id: id, status: 'PENDING' },
    { $set: { status: 'REJECTED', reviewNote: note, reviewedBy: actor.sub, reviewedAt: new Date() } },
    { new: true },
  );
  if (!updated) {
    if (!await VendorSignupModel.exists({ _id: id })) throw new NotFoundError('Request not found');
    throw new ConflictError('This request was already reviewed', 'SIGNUP_REVIEWED');
  }
  return updated;
}

// ─── Vendor KYC ─────────────────────────────────────────────────────────────

const maskAccount = (n?: string) => (n ? `${'•'.repeat(Math.max(0, n.length - 4))}${n.slice(-4)}` : '');

function kycValue(vendor: { gst?: string; pan?: string; bankDetails?: { accountNumber?: string; ifsc?: string; accountHolderName?: string }; agreement?: { url?: string } }, item: KycItem): boolean {
  if (item === 'gst') return !!vendor.gst;
  if (item === 'pan') return !!vendor.pan;
  if (item === 'bank') return !!(vendor.bankDetails?.accountNumber && vendor.bankDetails?.ifsc);
  return !!vendor.agreement?.url;
}

export async function listKycQueue(params: { status?: 'ACTION' | 'VERIFIED' | 'ALL'; q?: string }) {
  const filter: Record<string, unknown> = {};
  if (params.q) filter.companyName = { $regex: params.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  const vendors = await VendorModel.find(filter).select('companyName gst pan bankDetails agreement kyc active blacklisted createdAt').sort({ createdAt: -1 }).lean();
  const docCounts = await FileModel.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { entityType: VENDOR_KYC_ENTITY, deletedAt: { $exists: false } } },
    { $group: { _id: '$entityId', n: { $sum: 1 } } },
  ]);
  const docsOf = new Map(docCounts.map((d) => [String(d._id), d.n]));
  const rows = vendors.map((v) => {
    const items = KYC_ITEMS.map((item) => {
      const provided = kycValue(v, item);
      const check = v.kyc?.[item];
      const status: KycStatus | 'MISSING' = !provided ? 'MISSING' : (check?.status ?? 'PENDING');
      return { item, provided, status, note: check?.note ?? null, at: check?.at ?? null };
    });
    const verified = items.filter((i) => i.status === 'VERIFIED').length;
    const needsAction = items.some((i) => i.status === 'PENDING' || i.status === 'REJECTED' || i.status === 'MISSING');
    return {
      _id: v._id.toString(), companyName: v.companyName, active: v.active, blacklisted: v.blacklisted,
      gst: v.gst ?? '', pan: v.pan ?? '',
      bank: v.bankDetails?.accountNumber ? { account: maskAccount(v.bankDetails.accountNumber), ifsc: v.bankDetails.ifsc, holder: v.bankDetails.accountHolderName } : null,
      items, verified, needsAction, documents: docsOf.get(v._id.toString()) ?? 0,
    };
  });
  const filtered = params.status === 'VERIFIED' ? rows.filter((r) => !r.needsAction) : params.status === 'ACTION' ? rows.filter((r) => r.needsAction) : rows;
  return {
    items: filtered,
    summary: { total: rows.length, needsAction: rows.filter((r) => r.needsAction).length, fullyVerified: rows.filter((r) => !r.needsAction).length },
  };
}

export async function getVendorKyc(vendorId: string) {
  if (!Types.ObjectId.isValid(vendorId)) throw new NotFoundError('Vendor not found');
  const vendor = await VendorModel.findById(vendorId).select('companyName gst pan bankDetails agreement kyc contactPersons').populate('kyc.gst.by kyc.pan.by kyc.bank.by kyc.agreement.by', 'name').lean();
  if (!vendor) throw new NotFoundError('Vendor not found');
  const documents = await FileModel.find({ entityType: VENDOR_KYC_ENTITY, entityId: vendorId, deletedAt: { $exists: false } }).sort({ createdAt: -1 }).lean();
  return { vendor, documents };
}

export async function setVendorKyc(vendorId: string, input: { item: KycItem; status: KycStatus; note?: string }, actor: AccessTokenPayload) {
  if (!Types.ObjectId.isValid(vendorId)) throw new NotFoundError('Vendor not found');
  const vendor = await VendorModel.findById(vendorId).select('gst pan bankDetails agreement').lean();
  if (!vendor) throw new NotFoundError('Vendor not found');
  if (input.status === 'VERIFIED' && !kycValue(vendor, input.item)) {
    throw new ConflictError('Add this detail to the vendor before verifying it', 'KYC_VALUE_MISSING');
  }
  if (input.status === 'REJECTED' && !input.note?.trim()) throw new ConflictError('Say why it was rejected so the vendor can fix it', 'KYC_NOTE_REQUIRED');
  return VendorModel.findByIdAndUpdate(
    vendorId,
    { $set: { [`kyc.${input.item}`]: { status: input.status, note: input.note?.trim() || undefined, by: actor.sub, at: new Date() } } },
    { new: true },
  ).select('companyName kyc');
}

// ─── Coverage map ───────────────────────────────────────────────────────────

export async function getCoverage() {
  const since = new Date(Date.now() - 90 * 86400000);
  const [vendors, branches, subBranches, jobs] = await Promise.all([
    VendorModel.find({ active: true, blacklisted: { $ne: true } }).select('companyName serviceAreas').lean(),
    BranchModel.find({ active: true }).select('name coverage').lean(),
    SubBranchModel.find({ active: true }).select('name branchId coverage').lean(),
    ServiceRequestModel.find({ createdAt: { $gte: since } }).select('addressSnapshot.pinCode addressSnapshot.city addressSnapshot.geo addressSnapshot.landmark status').lean(),
  ]);
  type Pin = { pinCode: string; city?: string; vendors: { id: string; name: string }[]; branches: { id: string; name: string }[]; jobs90d: number; openJobs: number; point: LatLng | null; sum: { lat: number; lng: number; n: number } };
  const pins = new Map<string, Pin>();
  const pinOf = (code: string) => {
    let p = pins.get(code);
    if (!p) { p = { pinCode: code, vendors: [], branches: [], jobs90d: 0, openJobs: 0, point: null, sum: { lat: 0, lng: 0, n: 0 } }; pins.set(code, p); }
    return p;
  };
  for (const v of vendors) for (const code of v.serviceAreas?.pinCodes ?? []) pinOf(code).vendors.push({ id: v._id.toString(), name: v.companyName });
  for (const b of branches) for (const code of b.coverage?.pinCodes ?? []) pinOf(code).branches.push({ id: b._id.toString(), name: b.name });
  for (const sb of subBranches) for (const code of sb.coverage?.pinCodes ?? []) {
    const p = pinOf(code);
    if (!p.branches.some((b) => b.id === sb._id.toString())) p.branches.push({ id: sb._id.toString(), name: sb.name });
  }
  for (const j of jobs) {
    const code = j.addressSnapshot?.pinCode;
    if (!code) continue;
    const p = pinOf(code);
    p.jobs90d += 1;
    if (OPEN_FIELD_STATUSES.includes(j.status) || ['NEW', 'NEEDS_MANUAL_BRANCH_ASSIGNMENT', 'ASSIGNED_TO_BRANCH', 'ASSIGNED_TO_SUB_BRANCH', 'REASSIGNMENT_REQUIRED'].includes(j.status)) p.openJobs += 1;
    p.city ??= j.addressSnapshot?.city;
    const pt = addressPoint(j.addressSnapshot);
    if (pt) { p.sum.lat += pt.lat; p.sum.lng += pt.lng; p.sum.n += 1; }
  }
  const items = [...pins.values()].map(({ sum, ...p }) => ({
    ...p,
    point: sum.n ? { lat: Math.round((sum.lat / sum.n) * 1e5) / 1e5, lng: Math.round((sum.lng / sum.n) * 1e5) / 1e5 } : null,
    state: p.vendors.length + p.branches.length === 0 ? 'UNCOVERED' : p.vendors.length > 1 ? 'OVERLAP' : 'COVERED',
  })).sort((a, b) => b.jobs90d - a.jobs90d || a.pinCode.localeCompare(b.pinCode));
  return {
    items,
    summary: {
      pins: items.length,
      uncovered: items.filter((i) => i.state === 'UNCOVERED').length,
      overlap: items.filter((i) => i.state === 'OVERLAP').length,
      uncoveredJobs: items.filter((i) => i.state === 'UNCOVERED').reduce((n, i) => n + i.jobs90d, 0),
      vendors: vendors.length,
    },
  };
}

// ─── Partner-app settings & banners ─────────────────────────────────────────

export async function getVendorAppConfigForAdmin() {
  const config = await getOrCreateVendorAppConfig();
  return config.toObject();
}

export async function updateVendorAppConfig(input: {
  acceptMinutes?: number | null; supportPhone?: string; supportWhatsapp?: string; signupsOpen?: boolean;
  banners?: Omit<IVendorAppBanner, '_id'>[]; themeMode?: VendorThemeMode; themeKeys?: string[];
  graphicsMode?: VendorGraphicsMode; graphics?: ThemeGraphics; graphicsClips?: (SceneClip & { key: string })[];
}, actor: AccessTokenPayload) {
  await getOrCreateVendorAppConfig();
  const set: Record<string, unknown> = { updatedBy: actor.sub };
  const unset: Record<string, 1> = {};
  if (input.acceptMinutes === null) unset.acceptMinutes = 1;
  else if (input.acceptMinutes !== undefined) set.acceptMinutes = input.acceptMinutes;
  if (input.supportPhone !== undefined) set.supportPhone = input.supportPhone;
  if (input.supportWhatsapp !== undefined) set.supportWhatsapp = input.supportWhatsapp;
  if (input.signupsOpen !== undefined) set.signupsOpen = input.signupsOpen;
  if (input.banners) set.banners = input.banners.map((b, i) => ({ ...b, order: b.order ?? i }));
  if (input.themeMode !== undefined) set.themeMode = input.themeMode;
  if (input.themeKeys !== undefined) set.themeKeys = [...new Set(input.themeKeys)];
  if (input.graphicsMode !== undefined) set.graphicsMode = input.graphicsMode;
  if (input.graphics !== undefined) set.graphics = input.graphics;
  if (input.graphicsClips !== undefined) set.graphicsClips = input.graphicsClips;
  const config = await VendorAppConfigModel.findOneAndUpdate(
    { key: 'default' },
    { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
    { new: true, runValidators: true },
  );
  await refreshVendorAppConfigCache();
  return config;
}

/** What the partner app reads after sign-in. */
export async function getVendorAppConfigForApp() {
  const config = await VendorAppConfigModel.findOne({ key: 'default' }).lean();
  return {
    acceptMinutes: acceptWindowMinutes(),
    supportPhone: config?.supportPhone ?? null,
    supportWhatsapp: config?.supportWhatsapp ?? null,
    banners: (config?.banners ?? []).filter((b) => b.active).sort((a, b) => a.order - b.order)
      .map((b) => ({ id: b._id?.toString(), tag: b.tag, title: b.title, body: b.body, imageUrl: b.imageUrl ?? null })),
  };
}

/**
 * Public: the festival looks the partner app wears, in the customer app's
 * storefront festival shape (StoreTheme.fromJson), so both apps share one
 * theme library designed under Customer App → App Themes.
 */
export async function getPublicVendorAppTheme(now = new Date()) {
  const [config, storefront] = await Promise.all([
    VendorAppConfigModel.findOne({ key: 'default' }).select('themeMode themeKeys graphicsMode graphics graphicsClips').lean(),
    getPublicStorefront(now),
  ]);
  const mode: VendorThemeMode = config?.themeMode ?? 'SAME_AS_CUSTOMER';
  const picked = new Set(config?.themeKeys ?? []);
  const festivals = mode === 'OFF' ? [] : mode === 'PICK' ? storefront.festivals.filter((f) => picked.has(f.id)) : storefront.festivals;
  const graphicsMode: VendorGraphicsMode = config?.graphicsMode ?? 'SAME_AS_THEME';
  const own = config?.graphics;
  const dressed = festivals.map(({ graphics, ...festival }) => {
    if (graphicsMode === 'OFF' || (graphicsMode === 'CUSTOM' && !own?.enabled)) return festival;
    // A festival added after the own look was saved has no clip in it yet, so
    // it keeps the theme's.
    const clip = graphicsMode === 'CUSTOM' ? config?.graphicsClips?.find((c) => c.key === festival.id) : undefined;
    const look = clip && own ? phoneGraphics(clip, own) : graphics;
    return look ? { ...festival, graphics: look } : festival;
  });
  return { mode, festivals: dressed, autoFestivals: false, serverTime: now.toISOString() };
}

/** Public: lets the login screen show or hide "Become a partner". */
export async function getPublicVendorAppInfo() {
  const config = await VendorAppConfigModel.findOne({ key: 'default' }).select('signupsOpen supportPhone').lean();
  return { signupsOpen: config?.signupsOpen !== false, supportPhone: config?.supportPhone ?? null };
}
