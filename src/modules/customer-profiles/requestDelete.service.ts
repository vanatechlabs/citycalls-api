import { Types } from 'mongoose';
import { logActivity } from '../../lib/auditLog';
import { AccessTokenPayload } from '../../lib/jwt';
import { EstimateModel } from '../finance/estimates.model';
import { InvoiceModel } from '../finance/invoices.model';
import { RegistrationModel } from '../registrations/registration.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';

// All Bookings → select → Delete (Super Admin). A booking is a call not yet
// turned into a job ("registration:<id>") or a job ("job:<id>"). A job goes
// with the call it was made from, so the booking leaves the list whole.
// Money is never deleted: a job paid online, or with an invoice or estimate,
// is kept and counted as such.

export interface BookingDeleteResult {
  deleted: number;
  /** Jobs with a payment, invoice or estimate. */
  keptWithMoney: number;
  /** Keys no longer on record. */
  notFound: number;
}

const KEY = /^(job|registration):([a-f0-9]{24})$/i;

export function parseBookingKeys(keys: string[]) {
  const jobs: Types.ObjectId[] = [];
  const calls: Types.ObjectId[] = [];
  for (const key of keys) {
    const [, kind, id] = KEY.exec(key) ?? [];
    if (!id) continue;
    (kind.toLowerCase() === 'job' ? jobs : calls).push(new Types.ObjectId(id));
  }
  return { jobs, calls };
}

export async function deleteBookings(keys: string[], actor: AccessTokenPayload): Promise<BookingDeleteResult> {
  const { jobs, calls } = parseBookingKeys([...new Set(keys)]);
  let deleted = 0;
  let notFound = 0;

  // Calls: only those not made into a job (a converted call's booking is its job).
  if (calls.length) {
    const found = await RegistrationModel.find({ _id: { $in: calls } }).select('_id registrationNo serviceRequestId').lean();
    const free = found.filter((c) => !c.serviceRequestId);
    const converted = found.filter((c) => c.serviceRequestId).map((c) => c.serviceRequestId as Types.ObjectId);
    notFound += calls.length - found.length;
    if (free.length) {
      const result = await RegistrationModel.deleteMany({ _id: { $in: free.map((c) => c._id) }, serviceRequestId: { $exists: false } });
      deleted += result.deletedCount;
      await Promise.all(free.map((c) => logActivity({
        entityType: 'REGISTRATION', entityId: String(c._id), user: actor, action: 'DELETED', module: 'bookings',
        reason: `All Bookings: deleted ${c.registrationNo}`,
      })));
    }
    // (a key for a call that has since become a job: that job)
    jobs.push(...converted);
  }

  const jobIds = [...new Map(jobs.map((id) => [String(id), id])).values()];
  let keptWithMoney = 0;
  if (jobIds.length) {
    const [found, invoiced, estimated] = await Promise.all([
      ServiceRequestModel.find({ _id: { $in: jobIds } }).select('_id number prepayment').lean(),
      InvoiceModel.distinct('serviceRequestId', { serviceRequestId: { $in: jobIds } }),
      EstimateModel.distinct('serviceRequestId', { serviceRequestId: { $in: jobIds } }),
    ]);
    notFound += jobIds.length - found.length;
    const withMoney = new Set([...invoiced, ...estimated].map(String));
    const removable = found.filter((job) => !job.prepayment && !withMoney.has(String(job._id)));
    keptWithMoney += found.length - removable.length;
    if (removable.length) {
      const ids = removable.map((job) => job._id);
      const result = await ServiceRequestModel.deleteMany({ _id: { $in: ids } });
      deleted += result.deletedCount;
      // The calls these jobs were made from go with them.
      await RegistrationModel.deleteMany({ serviceRequestId: { $in: ids } });
      await Promise.all(removable.map((job) => logActivity({
        entityType: 'SERVICE_REQUEST', entityId: String(job._id), user: actor, action: 'DELETED', module: 'bookings',
        reason: `All Bookings: deleted ${job.number}`,
      })));
    }
  }
  return { deleted, keptWithMoney, notFound };
}
