import { Types } from 'mongoose';
import { FieldLocationModel, VendorAppConfigModel, IVendorAppBanner, VendorGraphicsMode, VendorThemeMode } from './vendorApp.model';
import { getPublicStorefront, phoneGraphics } from '../customer-app/storefront/storefront.service';
import { assertOwnImages } from '../app-content/ownImages';
import { changedTexts } from '../app-content/appTexts.service';
import { assertThemesExist, finishedStyles, listTipThemes } from '../app-content/tips.service';
import { vendorHome, VendorHomeInput } from './vendorAppHome';
import type { SceneClip, ThemeGraphics } from '../customer-app/storefront/themeGraphics';
import { getOrCreateVendorAppConfig, refreshVendorAppConfigCache } from './vendorAppConfig';
import { EmployeeModel } from '../employees/employees.model';
import { VendorModel, VendorTechnicianModel, KYC_ITEMS, KycItem, KycStatus, OPTIONAL_KYC_ITEMS } from '../vendors/vendors.model';
import { TeamModel, BranchModel, SubBranchModel } from '../organization/organization.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { CustomerProductModel } from '../customers/customers.model';
import { FileModel } from '../files/files.model';
import { maskedBank } from '../onboarding/bankChange.service';
import { licenceView, maskAccount, maskPan, PartnerIdentity } from '../onboarding/partnerIdentity';
import { papersOf, papersWaiting, replacedPapers } from '../onboarding/partnerPapers';
import { listVendorTechnicians, vendorPapers } from '../vendors/vendors.service';
import { rankCandidates } from '../dispatch/candidates';
import type { Candidate } from '../dispatch/eligibility';
import { NotFoundError, ConflictError, ForbiddenError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { DataScope } from '../users/users.types';
import { addressPoint, LatLng } from '../../lib/geoDistance';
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

// "Live" on the Live Technicians map: the app sends a fix every few minutes
// while it is open, so anything older is shown as an old position.
const LIVE_LOCATION_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;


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

// ─── Live technicians panel ─────────────────────────────────────────────────

type LiveSignal = 'LIVE' | 'STALE' | 'UNAVAILABLE';
type LiveState = 'TRAVELLING' | 'ON_SITE' | 'BUSY' | 'FREE' | 'OFF_TODAY' | 'NOT_SIGNED_IN';

export async function listLiveTechnicians(params: { branchId?: string }, scope: DataScope, user: AccessTokenPayload) {
  // null matches nobody: a branch login without a branch must not see every branch.
  const place: Record<string, unknown> = scope === 'TEAM' ? { teamId: user.teamId ?? null }
    : scope === 'SUB_BRANCH' ? { subBranchId: user.subBranchId ?? null }
      : scope === 'BRANCH' ? { branchId: user.branchId ?? null }
        : params.branchId ? { branchId: params.branchId } : {};
  const now = new Date();
  const { start, end } = indiaDayRange(now);
  const weekday = new Date(start.getTime() + 5.5 * 3600_000).getUTCDay();

  const [employees, technicians] = await Promise.all([
    EmployeeModel.find({ active: true, ...place })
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
  const isLive = (at: Date) => now.getTime() - at.getTime() < LIVE_LOCATION_MS;
  /** No days picked = every day. */
  const worksToday = (days?: number[]) => !days?.length || days.includes(weekday);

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
      /** LIVE: seen in the last minutes. STALE: only an older place is known. UNAVAILABLE: never shared one. */
      signal: (!loc ? 'UNAVAILABLE' : isLive(loc.at) ? 'LIVE' : 'STALE') as LiveSignal,
      lastSeenAt: loc?.at ?? null,
      location: loc ? { lat: loc.geo.lat, lng: loc.geo.lng, at: loc.at, fresh: isLive(loc.at) } : null,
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
      availableToday: (e.availability ?? []).find((a) => a.day === weekday)?.available !== false && worksToday(e.partnerProfile?.workingDays),
      jobs: jobs.filter((j) => j.assigneeType === 'EMPLOYEE' && j.assigneeId?.toString() === e._id.toString()),
    })),
    ...liveTechs.map((t) => rowFor({
      kind: 'VENDOR_TECHNICIAN', id: t._id.toString(), userId: t.userId!._id.toString(), name: t.userId!.name, mobile: t.userId!.mobile,
      userStatus: t.userId!.status, lastLoginAt: t.userId!.lastLoginAt, company: t.vendorId!.companyName, vendorId: t.vendorId!._id.toString(),
      availableToday: worksToday(t.partnerProfile?.workingDays),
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
      live: rows.filter((r) => r.signal === 'LIVE').length,
      stale: rows.filter((r) => r.signal === 'STALE').length,
      unavailable: rows.filter((r) => r.signal === 'UNAVAILABLE').length,
    },
    generatedAt: now,
  };
}

// ─── Dispatch suggestions ───────────────────────────────────────────────────

/** A phone's place counts here for this long; the engine itself decides what distance is worth. */
const SEEN_MS = 2 * 60 * 60 * 1000;

/**
 * Who could be sent, for the Dispatch Board. The answer comes from the one
 * assignment engine (modules/dispatch); this only puts it in the shape the
 * board reads.
 */
export async function getDispatchSuggestions(serviceRequestId: string, params: { branchId?: string }, scope: DataScope, user: AccessTokenPayload) {
  if (!Types.ObjectId.isValid(serviceRequestId)) throw new NotFoundError('Service request not found');
  const sr = await ServiceRequestModel.findById(serviceRequestId).lean();
  if (!sr) throw new NotFoundError('Service request not found');
  const inBranch = scope === 'BRANCH' || scope === 'SUB_BRANCH';
  if (inBranch && sr.branchId && sr.branchId.toString() !== user.branchId) throw new NotFoundError('Service request not found');
  const branchId = (inBranch ? user.branchId : params.branchId) || sr.branchId?.toString();

  const { ctx, candidates } = await rankCandidates(sr, { branchId });
  const idsOf = (type: Candidate['assigneeType']) => candidates.filter((c) => c.assigneeType === type).map((c) => c.assigneeId);
  const [employees, vendors, staff, product, teams] = await Promise.all([
    EmployeeModel.find({ _id: { $in: idsOf('EMPLOYEE') } }).select('userId subBranchId teamId').populate<{ userId: { _id: Types.ObjectId; lastLoginAt?: Date } | null }>('userId', 'lastLoginAt').lean(),
    VendorModel.find({ _id: { $in: idsOf('VENDOR') } }).select('servicesOffered brandsHandled kyc').lean(),
    VendorTechnicianModel.find({ vendorId: { $in: idsOf('VENDOR') }, active: true }).select('vendorId').lean(),
    sr.customerProductId ? CustomerProductModel.findById(sr.customerProductId).select('brandId').lean() : null,
    branchId ? TeamModel.find({ branchId, active: true }).lean() : [],
  ]);
  const employeeOf = new Map(employees.map((e) => [e._id.toString(), e]));
  const vendorOf = new Map(vendors.map((v) => [v._id.toString(), v]));
  const seen = new Map((await FieldLocationModel.find({ userId: { $in: employees.map((e) => e.userId?._id).filter(Boolean) }, at: { $gte: new Date(Date.now() - SEEN_MS) } }).lean()).map((l) => [l.userId.toString(), l.at]));

  const base = (c: Candidate) => ({
    id: c.assigneeId, name: c.name, score: c.score, distanceKm: c.distanceKm,
    openJobs: c.workload.openJobs, skillMatch: c.matchingSkills[0] ?? null,
    rating: c.performance?.rating != null ? { avg: c.performance.rating, count: c.performance.ratingCount } : null,
    reasons: c.reasons,
    warnings: [...(c.current ? ['Already assigned'] : []), ...(c.declinedReason ? [c.declinedReason] : []), ...c.blockers.map((b) => b.message)],
    /** Why they can't be sent, or only with a reason. Empty = can take the job. */
    blockers: c.blockers,
  });
  const employeeSuggestions = candidates.filter((c) => c.assigneeType === 'EMPLOYEE').map((c) => {
    const employee = employeeOf.get(c.assigneeId);
    const view = base(c);
    return {
      ...view, assigneeType: 'EMPLOYEE' as const, mobile: c.mobile,
      subBranchId: employee?.subBranchId?.toString(), teamId: employee?.teamId?.toString(),
      locationAt: seen.get(String(employee?.userId?._id)) ?? null,
      sameDayJobs: c.workload.sameDay, capacity: c.workload.capacity, available: c.availability.available,
      warnings: [...view.warnings, ...(employee?.userId?.lastLoginAt ? [] : ['Not signed in to the app yet'])],
    };
  });
  const vendorSuggestions = candidates.filter((c) => c.assigneeType === 'VENDOR').map((c) => {
    const vendor = vendorOf.get(c.assigneeId);
    const technicians = staff.filter((t) => t.vendorId.toString() === c.assigneeId).length;
    const view = base(c);
    return {
      ...view, assigneeType: 'VENDOR' as const,
      coversPin: c.serviceArea.matches,
      offersService: (vendor?.servicesOffered ?? []).some((s) => s.toString() === sr.serviceId?.toString()),
      handlesBrand: !!product?.brandId && (vendor?.brandsHandled ?? []).some((b) => b.toString() === product.brandId!.toString()),
      technicians, kycVerified: KYC_ITEMS.filter((item) => vendor?.kyc?.[item]?.status === 'VERIFIED').length,
      warnings: [...view.warnings, ...(technicians ? [] : ['No technicians added'])],
    };
  });

  const employeeByUser = new Map(employeeSuggestions.map((e) => [String(employeeOf.get(e.id)?.userId?._id), e]));
  const vendorById = new Map(vendorSuggestions.map((v) => [v.id, v]));
  const teamSuggestions = teams.map((t) => {
    const members = t.memberIds.map((m) => employeeByUser.get(m.toString())).filter((m): m is (typeof employeeSuggestions)[number] => !!m);
    const partnerVendors = (t.vendorIds ?? []).map((v) => vendorById.get(v.toString())).filter((v): v is (typeof vendorSuggestions)[number] => !!v);
    const canGo = (p: { blockers: unknown[] }) => Number(!p.blockers.length);
    const best = [...members, ...partnerVendors].sort((a, b) => canGo(b) - canGo(a) || b.score - a.score)[0];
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

  const hasMapPin = !!addressPoint(sr.addressSnapshot);
  return {
    serviceRequestId: sr._id.toString(),
    branchId: branchId ?? null,
    job: {
      number: sr.number,
      service: ctx.serviceName,
      pinCode: sr.addressSnapshot?.pinCode ?? null,
      hasMapPin,
      scheduledDate: sr.scheduledDate ?? null,
      scheduledSlot: sr.scheduledSlot ?? null,
    },
    employees: employeeSuggestions,
    vendors: vendorSuggestions,
    teams: teamSuggestions,
    notes: [
      ...(!branchId ? ['Pick a branch to see employees and teams.'] : []),
      ...(!hasMapPin ? ['This address has no map pin, so distance is not used.'] : []),
    ],
  };
}

// ─── Vendor KYC ─────────────────────────────────────────────────────────────

function kycValue(vendor: { gst?: string; pan?: string; bankDetails?: { accountNumber?: string; ifsc?: string; accountHolderName?: string }; agreement?: { url?: string }; identity?: PartnerIdentity }, item: KycItem): boolean {
  if (item === 'aadhaar') return !!(vendor.identity?.aadhaarLast4 || vendor.identity?.aadhaarFileId);
  if (item === 'drivingLicence') return !!vendor.identity?.drivingLicence;
  if (item === 'gst') return !!vendor.gst;
  if (item === 'pan') return !!vendor.pan;
  if (item === 'bank') return !!(vendor.bankDetails?.accountNumber && vendor.bankDetails?.ifsc);
  return !!vendor.agreement?.url;
}

export async function listKycQueue(params: { status?: 'ACTION' | 'VERIFIED' | 'ALL'; q?: string }) {
  const filter: Record<string, unknown> = {};
  if (params.q) filter.companyName = { $regex: params.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  const vendors = await VendorModel.find(filter).select('companyName gst pan bankDetails agreement kyc active blacklisted createdAt +identity').sort({ createdAt: -1 }).lean();
  const team = await VendorTechnicianModel.find({ active: true, identity: { $exists: true } }).select('vendorId +identity').lean();
  const teamWaiting = new Map<string, number>();
  for (const t of team) if (papersWaiting(papersOf({ identity: t.identity }))) teamWaiting.set(String(t.vendorId), (teamWaiting.get(String(t.vendorId)) ?? 0) + 1);
  const docCounts = await FileModel.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { entityType: VENDOR_KYC_ENTITY, deletedAt: { $exists: false } } },
    { $group: { _id: '$entityId', n: { $sum: 1 } } },
  ]);
  const docsOf = new Map(docCounts.map((d) => [String(d._id), d.n]));
  const rows = vendors.map((v) => {
    // Aadhaar and driving licence only count once they are there.
    const items = [...KYC_ITEMS, ...OPTIONAL_KYC_ITEMS.filter((item) => kycValue(v, item))].map((item: KycItem) => {
      const provided = kycValue(v, item);
      const check = v.kyc?.[item];
      const status: KycStatus | 'MISSING' = !provided ? 'MISSING' : (check?.status ?? 'PENDING');
      return { item, provided, status, note: check?.note ?? null, at: check?.at ?? null };
    });
    const verified = items.filter((i) => i.status === 'VERIFIED' && (KYC_ITEMS as readonly string[]).includes(i.item)).length;
    const technicians = teamWaiting.get(v._id.toString()) ?? 0;
    const needsAction = technicians > 0 || items.some((i) => i.status === 'PENDING' || i.status === 'REJECTED' || i.status === 'MISSING');
    return {
      _id: v._id.toString(), companyName: v.companyName, active: v.active, blacklisted: v.blacklisted,
      gst: v.gst ?? '', pan: maskPan(v.pan),
      bank: v.bankDetails?.accountNumber ? { account: maskAccount(v.bankDetails.accountNumber), ifsc: v.bankDetails.ifsc, holder: v.bankDetails.accountHolderName } : null,
      drivingLicence: licenceView(v.identity?.drivingLicence),
      /** People of the team whose papers nobody checked yet. */
      techniciansWaiting: technicians,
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
  const vendor = await VendorModel.findById(vendorId).select('companyName gst pan bankDetails agreement kyc contactPersons partnerProfile +identity').populate('kyc.gst.by kyc.pan.by kyc.bank.by kyc.agreement.by kyc.aadhaar.by kyc.drivingLicence.by', 'name').lean();
  if (!vendor) throw new NotFoundError('Vendor not found');
  const documents = await FileModel.find({ entityType: VENDOR_KYC_ENTITY, entityId: vendorId, deletedAt: { $exists: false } }).sort({ createdAt: -1 }).lean();
  const { bankDetails, pan, identity, ...rest } = vendor;
  const team = (await listVendorTechnicians(vendorId)).map((t) => ({ _id: String(t._id), name: t.userId?.name ?? 'No name', mobile: t.userId?.mobile ?? '', active: t.active, partnerProfile: t.partnerProfile, papers: t.papers, replacedPapers: t.replacedPapers }));
  return { ...vendorPapers(vendor), replacedPapers: replacedPapers(identity), team, vendor: { ...rest, pan: maskPan(pan), bankDetails: maskedBank(bankDetails) ?? undefined }, documents };
}

/** The full PAN, to compare it with the card. The route logs who looked. */
export async function getVendorPan(vendorId: string): Promise<{ pan: string }> {
  const vendor = Types.ObjectId.isValid(vendorId) ? await VendorModel.findById(vendorId).select('pan').lean() : null;
  if (!vendor?.pan) throw new NotFoundError(vendor ? 'No PAN is saved for this vendor' : 'Vendor not found');
  return { pan: vendor.pan };
}

export async function setVendorKyc(vendorId: string, input: { item: KycItem; status: KycStatus; note?: string }, actor: AccessTokenPayload) {
  if (!Types.ObjectId.isValid(vendorId)) throw new NotFoundError('Vendor not found');
  const vendor = await VendorModel.findById(vendorId).select('gst pan bankDetails agreement +identity').lean();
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
  // The themes come along: who edits this page may not have the tips page.
  return { ...config.toObject(), home: vendorHome(config.home), tipThemes: await listTipThemes() };
}

type BannerInput = Omit<IVendorAppBanner, '_id' | 'themeId' | 'order'> & { themeId?: string | null; order?: number };

export async function updateVendorAppConfig(input: {
  acceptMinutes?: number | null; supportPhone?: string; supportWhatsapp?: string; signupsOpen?: boolean;
  banners?: BannerInput[]; home?: VendorHomeInput; themeMode?: VendorThemeMode; themeKeys?: string[];
  graphicsMode?: VendorGraphicsMode; graphics?: ThemeGraphics; graphicsClips?: (SceneClip & { key: string })[];
}, actor: AccessTokenPayload, hosts: string[] = []) {
  const current = await getOrCreateVendorAppConfig();
  if (input.banners) {
    await Promise.all([
      assertThemesExist(input.banners.map((b) => b.themeId), 'banners'),
      assertOwnImages(input.banners.map((b, i) => ({ field: `banners.${i}.imageUrl`, value: b.imageUrl })), hosts, current.banners.map((b) => b.imageUrl)),
    ]);
  }
  const set: Record<string, unknown> = { updatedBy: actor.sub };
  const unset: Record<string, 1> = {};
  if (input.acceptMinutes === null) unset.acceptMinutes = 1;
  else if (input.acceptMinutes !== undefined) set.acceptMinutes = input.acceptMinutes;
  if (input.supportPhone !== undefined) set.supportPhone = input.supportPhone;
  if (input.supportWhatsapp !== undefined) set.supportWhatsapp = input.supportWhatsapp;
  if (input.signupsOpen !== undefined) set.signupsOpen = input.signupsOpen;
  if (input.banners) set.banners = input.banners.map((b, i) => ({ ...b, order: b.order ?? i }));
  if (input.home) set.home = vendorHome({ ...current.home, ...input.home });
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
  return config && { ...config.toObject(), home: vendorHome(config.home), tipThemes: await listTipThemes() };
}

/** What the partner app reads after sign-in. */
export async function getVendorAppConfigForApp() {
  const [config, texts] = await Promise.all([VendorAppConfigModel.findOne({ key: 'default' }).lean(), changedTexts('vendor')]);
  const banners = (config?.banners ?? []).filter((b) => b.active).sort((a, b) => a.order - b.order);
  const styles = await finishedStyles(banners);
  return {
    acceptMinutes: acceptWindowMinutes(),
    supportPhone: config?.supportPhone ?? null,
    supportWhatsapp: config?.supportWhatsapp ?? null,
    banners: banners.map((b, i) => ({
      id: b._id?.toString(), tag: b.tag, title: b.title, body: b.body, imageUrl: b.imageUrl ?? null,
      // null = the app's own photo look.
      style: styles[i], layout: b.layout ?? 'wide', imagePosition: b.imagePosition ?? 'background', button: b.button ?? null,
    })),
    texts,
    home: vendorHome(config?.home),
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
  const [config, texts] = await Promise.all([
    VendorAppConfigModel.findOne({ key: 'default' }).select('signupsOpen supportPhone home').lean(),
    changedTexts('vendor'),
  ]);
  return { signupsOpen: config?.signupsOpen !== false, supportPhone: config?.supportPhone ?? null, texts, home: vendorHome(config?.home) };
}
