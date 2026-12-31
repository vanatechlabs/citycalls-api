import { Types } from 'mongoose';
import { ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors';
import { addressPoint, distanceMeters, LatLng } from '../../lib/geoDistance';
import { AccessTokenPayload } from '../../lib/jwt';
import { trigger } from '../../lib/notifications';
import { isCustomerRole } from '../../lib/ownCustomerScope';
import { isFieldRole } from '../../lib/ownFieldScope';
import { emitTechnicianLocationUpdated } from '../../realtime';
import { ActivityLogModel } from '../audit/activityLog.model';
import { jobGroup } from '../customer-profiles/requestStatus';
import type { PartnerType } from '../dispatch/eligibility';
import { EmployeeModel } from '../employees/employees.model';
import { fileUrls } from '../files/files.service';
import { DataScope } from '../users/users.types';
import { UserModel } from '../users/users.model';
import { saveFieldLocation } from '../vendor-app/vendorApp.service';
import { VendorModel, VendorTechnicianModel } from '../vendors/vendors.model';
import { IServiceRequest, ServiceRequestModel, ServiceRequestStatus } from './serviceRequests.model';
import { assertOwnServiceRequestAccess } from './serviceRequests.service';

// Where the technician of a job is. Only the last position is kept, on the
// job: no trail of where somebody has been.

/** The visit itself, from Start travel until the work is done. This is also all a customer ever sees. */
const ON_VISIT: ServiceRequestStatus[] = [
  'TECHNICIAN_EN_ROUTE', 'TECHNICIAN_ARRIVED', 'INSPECTION_STARTED', 'INSPECTION_COMPLETED', 'ESTIMATE_PENDING', 'ESTIMATE_SHARED',
  'AWAITING_CUSTOMER_APPROVAL', 'ESTIMATE_APPROVED', 'WORK_STARTED', 'WORK_IN_PROGRESS',
];
/** Accepted, not yet on the way. */
const BEFORE_VISIT: ServiceRequestStatus[] = ['ACCEPTED', 'APPOINTMENT_SCHEDULED', 'RESCHEDULED'];
// On hold, waiting for parts or the customer not home: the technician leaves,
// and where they go next is not this job's business.
const TAKES_POINTS = [...BEFORE_VISIT, ...ON_VISIT];

const LIVE_MS = 2 * 60_000;
/** A point later than this says nothing about "nearly there". */
const NEARBY_FRESH_MS = 5 * 60_000;
const NEARBY_RADIUS_M = 500;

export interface LocationPoint extends LatLng { accuracy?: number; recordedAt?: Date }
export interface PingResult { distanceMeters: number | null; nearbyAlertSent: boolean; accepted: number; ignored: number }

/** The customer's place when it is really known; a PIN code centre says nothing about being near. */
const exactPlace = (job: Pick<IServiceRequest, 'addressSnapshot'>) => (job.addressSnapshot?.geoAccuracy === 'APPROXIMATE' ? undefined : addressPoint(job.addressSnapshot));

const same = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '');

/**
 * One position, or several kept while the phone was offline. Points from
 * before the technician took the job, and ones we already have a newer one
 * for, are left out; sending the same list twice changes nothing.
 */
export async function recordLocation(serviceRequestId: string, points: LocationPoint[], scope: DataScope, user: AccessTokenPayload, now = new Date()): Promise<PingResult> {
  if (!isFieldRole(user.role)) throw new ForbiddenError('Only field staff can share a live location');
  if (!Types.ObjectId.isValid(serviceRequestId)) throw new NotFoundError('Service request not found');
  const job = await ServiceRequestModel.findById(serviceRequestId)
    .select('status number customerId assigneeType assigneeId vendorTechnicianUserId branchId subBranchId addressSnapshot scheduledDate scheduledSlot assignedAt acceptedAt +lastLocation +arrivalAlert')
    .lean<IServiceRequest>();
  if (!job) throw new NotFoundError('Service request not found');
  await assertOwnServiceRequestAccess(job, scope, user);
  // An owner sees the job too, but it is the technician who is on the way.
  if (job.vendorTechnicianUserId && !same(job.vendorTechnicianUserId, user.sub)) throw new ForbiddenError('Only the technician on this job shares a location');
  if (!TAKES_POINTS.includes(job.status)) throw new ConflictError('Live location is shared only from accepting the job until the work is finished', 'JOB_NOT_ACTIVE');

  const startedAt = job.acceptedAt ?? job.assignedAt;
  const known = job.lastLocation && same(job.lastLocation.userId, user.sub) ? job.lastLocation.at : undefined;
  const fresh = points
    // A phone whose clock runs ahead is still there now, not in the future.
    .map((p) => ({ ...p, at: p.recordedAt && p.recordedAt < now ? p.recordedAt : now }))
    .filter((p) => (!startedAt || p.at >= startedAt) && (!known || p.at > known))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const moments = new Set(fresh.map((p) => p.at.getTime()));
  const newest = fresh[fresh.length - 1];
  const place = exactPlace(job);
  const away = (p: LatLng) => (place ? Math.round(distanceMeters(p, place)) : null);
  const result: PingResult = { distanceMeters: newest ? away(newest) : job.lastLocation ? away(job.lastLocation) : null, nearbyAlertSent: false, accepted: moments.size, ignored: points.length - moments.size };
  if (!newest) return result;

  const geo = { lat: newest.lat, lng: newest.lng };
  const saved = await ServiceRequestModel.updateOne(
    // Still theirs and still active; and never back to an older place.
    { _id: job._id, status: { $in: TAKES_POINTS }, assigneeType: job.assigneeType, assigneeId: job.assigneeId, vendorTechnicianUserId: job.vendorTechnicianUserId ?? null,
      $or: [{ 'lastLocation.at': { $exists: false } }, { 'lastLocation.at': { $lt: newest.at } }, { 'lastLocation.userId': { $ne: user.sub } }] },
    { $set: { lastLocation: { ...geo, ...(newest.accuracy !== undefined ? { accuracy: newest.accuracy } : {}), at: newest.at, userId: user.sub } } },
    { timestamps: false },
  );
  if (!saved.matchedCount) return result;

  // The customer listens on this channel, so nothing goes out before Start travel.
  if (ON_VISIT.includes(job.status)) {
    emitTechnicianLocationUpdated(serviceRequestId, { serviceRequestId, geo, at: newest.at, distanceMeters: result.distanceMeters, state: signalOf(newest.at, now) });
  }
  // Last known spot for the office's live panel and dispatch suggestions.
  await saveFieldLocation(user.sub, geo, serviceRequestId, newest.at).catch(() => undefined);
  if (job.status === 'TECHNICIAN_EN_ROUTE' && result.distanceMeters !== null && now.getTime() - newest.at.getTime() < NEARBY_FRESH_MS) {
    result.nearbyAlertSent = await tellNearlyThere(job, result.distanceMeters, user);
  }
  return result;
}

/**
 * The arrival alert: the first position inside NEARBY_RADIUS_M of the
 * booking's map pin tells the resident once per visit, so they can be home,
 * tell the guard, or have the Mygate invite ready.
 */
async function tellNearlyThere(job: IServiceRequest, distance: number, user: AccessTokenPayload): Promise<boolean> {
  if (distance > NEARBY_RADIUS_M) return false;
  const technicianUserId = job.vendorTechnicianUserId ?? new Types.ObjectId(user.sub);
  const existing = job.arrivalAlert;
  const alreadySent = !!existing && same(existing.technicianUserId, technicianUserId)
    && existing.scheduledDate?.getTime() === job.scheduledDate?.getTime() && existing.scheduledSlot === job.scheduledSlot;
  if (alreadySent) return false;
  // Compare-and-set so two overlapping pings can't both notify.
  const claimed = await ServiceRequestModel.updateOne(
    { _id: job._id, 'arrivalAlert.sentAt': existing?.sentAt ?? { $exists: false } },
    { $set: { arrivalAlert: { technicianUserId, scheduledDate: job.scheduledDate, scheduledSlot: job.scheduledSlot, sentAt: new Date() } } },
    { timestamps: false },
  );
  if (!claimed.modifiedCount) return false;
  void trigger('TECHNICIAN_NEARBY', {
    recipient: { customerId: job.customerId.toString() },
    variables: { serviceRequestId: String(job._id), number: job.number, distance: distance < 100 ? 'less than 100 m' : `about ${Math.round(distance / 50) * 50} m` },
  });
  return true;
}

// ── Reading it ──────────────────────────────────────────────────────────────

export type TrackingState = 'NOT_STARTED' | 'LIVE' | 'STALE' | 'UNAVAILABLE' | 'ENDED';

/** The one meaning of "live": heard from in the last two minutes. */
const signalOf = (at: Date | undefined, now: Date): 'LIVE' | 'STALE' | 'UNAVAILABLE' => (!at ? 'UNAVAILABLE' : now.getTime() - at.getTime() < LIVE_MS ? 'LIVE' : 'STALE');

export interface JobTracking {
  jobStatus: ServiceRequestStatus;
  state: TrackingState;
  technician: { name: string; phone: string | null; photoUrl: string | null; partnerType: PartnerType; vendorName: string | null } | null;
  /** Only while the job is active. */
  location: { lat: number; lng: number; accuracy?: number; at: Date } | null;
  destination: { lat: number; lng: number; accuracy: 'EXACT' | 'APPROXIMATE' } | null;
  distanceKm: number | null;
  steps: { key: string; label: string; at: Date | null }[];
}

/** Who has the job, and whose phone may speak for it. */
async function whoIsOnIt(job: IServiceRequest): Promise<{ technician: JobTracking['technician']; userId?: string }> {
  if (jobGroup(job.status) === 'UNASSIGNED' || !job.assigneeId) return { technician: null };
  if (job.assigneeType === 'EMPLOYEE') {
    const employee = await EmployeeModel.findById(job.assigneeId).select('userId profilePhotoFileId').lean();
    const user = employee && await UserModel.findById(employee.userId).select('name mobile').lean();
    if (!employee || !user) return { technician: null };
    const photos = await fileUrls([employee.profilePhotoFileId]);
    return { userId: String(employee.userId), technician: { name: user.name, phone: user.mobile ?? null, photoUrl: photos.get(String(employee.profilePhotoFileId)) ?? null, partnerType: 'EMPLOYEE', vendorName: null } };
  }
  if (job.assigneeType !== 'VENDOR') return { technician: null };
  const vendor = await VendorModel.findById(job.assigneeId).select('companyName').lean();
  if (!vendor) return { technician: null };
  if (job.vendorTechnicianUserId) {
    const [user, member] = await Promise.all([
      UserModel.findById(job.vendorTechnicianUserId).select('name mobile').lean(),
      VendorTechnicianModel.findOne({ userId: job.vendorTechnicianUserId }).select('profilePhotoFileId').lean(),
    ]);
    const photos = await fileUrls([member?.profilePhotoFileId]);
    if (user) return { userId: String(job.vendorTechnicianUserId), technician: { name: user.name, phone: user.mobile ?? null, photoUrl: photos.get(String(member?.profilePhotoFileId)) ?? null, partnerType: 'VENDOR_TECHNICIAN', vendorName: vendor.companyName } };
  }
  // The company has not said yet who goes: its owner is the one to call.
  const owner = await UserModel.findOne({ vendorId: job.assigneeId, role: 'VENDOR_OWNER', status: 'ACTIVE' }).select('mobile').lean();
  return { userId: job.lastLocation ? String(job.lastLocation.userId) : undefined, technician: { name: vendor.companyName, phone: owner?.mobile ?? null, photoUrl: null, partnerType: 'VENDOR', vendorName: vendor.companyName } };
}

/** Moments of a job from before they were kept on the job itself. */
async function timesFromLog(job: IServiceRequest): Promise<Map<string, Date>> {
  const times = new Map<string, Date>();
  if (job.assignedAt || jobGroup(job.status) === 'UNASSIGNED') return times;
  const rows = await ActivityLogModel.find({ entityType: 'SERVICE_REQUEST', entityId: job._id, action: 'STATUS_CHANGED' }).select('newValue timestamp').sort({ timestamp: 1 }).limit(200).lean();
  for (const row of rows) {
    const status = (row.newValue as { status?: unknown } | undefined)?.status;
    if (typeof status === 'string') times.set(status, row.timestamp);
  }
  return times;
}

async function stepsOf(job: IServiceRequest): Promise<JobTracking['steps']> {
  const old = await timesFromLog(job);
  const step = (key: string, label: string, at: Date | undefined, status?: string) => ({ key, label, at: at ?? (status ? old.get(status) : undefined) ?? null });
  const steps = [
    step('BOOKED', job.isReopen ? 'Repeat visit created' : 'Booked', job.createdAt),
    step('ASSIGNED', 'Technician assigned', job.assignedAt),
    step('ACCEPTED', 'Accepted', job.acceptedAt, 'ACCEPTED'),
    step('EN_ROUTE', 'On the way', job.enRouteAt, 'TECHNICIAN_EN_ROUTE'),
    step('ARRIVED', 'Arrived', job.arrivedAt, 'TECHNICIAN_ARRIVED'),
    step('WORK_STARTED', 'Work started', job.workStartedAt, 'WORK_STARTED'),
    step('COMPLETED', 'Work finished', job.completedAt),
  ];
  if (job.status === 'CANCELLED') return [...steps.filter((s) => s.at), step('CANCELLED', 'Cancelled', job.cancelledAt ?? job.updatedAt)];
  return [...steps, step('CLOSED', 'Paid and closed', job.closedAt)];
}

export async function getTracking(serviceRequestId: string, scope: DataScope, user: AccessTokenPayload, now = new Date()): Promise<JobTracking> {
  const job = Types.ObjectId.isValid(serviceRequestId) ? await ServiceRequestModel.findById(serviceRequestId).select('+lastLocation').lean<IServiceRequest>() : null;
  if (!job) throw new NotFoundError('Service request not found');
  await assertOwnServiceRequestAccess(job, scope, user);
  const forCustomer = isCustomerRole(user.role);
  const [{ technician, userId }, steps] = await Promise.all([whoIsOnIt(job), stepsOf(job)]);

  const group = jobGroup(job.status);
  const over = group === 'COMPLETED' || group === 'CANCELLED';
  const waiting = group === 'UNASSIGNED' || job.status.startsWith('ASSIGNED_TO_') || job.status === 'OUTSOURCED';
  const last = job.lastLocation;
  // After a change of technician the old position belongs to somebody else.
  const visible = !!last && !over && !waiting && !!userId && same(last.userId, userId) && (!forCustomer || ON_VISIT.includes(job.status));
  const signal = signalOf(visible ? last.at : undefined, now);
  const state: TrackingState = over ? 'ENDED' : waiting || (signal === 'UNAVAILABLE' && BEFORE_VISIT.includes(job.status)) ? 'NOT_STARTED' : signal;

  const point = addressPoint(job.addressSnapshot);
  const rough = job.addressSnapshot?.geoAccuracy === 'APPROXIMATE';
  const km = visible && point ? distanceMeters(last, point) / 1000 : null;
  return {
    jobStatus: job.status,
    state,
    // A customer sees who is coming; calling goes through the office as before.
    technician: technician && forCustomer ? { ...technician, phone: null } : technician,
    location: visible ? { lat: last.lat, lng: last.lng, ...(last.accuracy !== undefined ? { accuracy: last.accuracy } : {}), at: last.at } : null,
    destination: point ? { ...point, accuracy: rough ? 'APPROXIMATE' : 'EXACT' } : null,
    distanceKm: km === null ? null : rough ? Math.round(km) : Math.round(km * 10) / 10,
    steps,
  };
}
