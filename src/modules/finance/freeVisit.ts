import { ConflictError } from '../../lib/errors';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';

/** A repeat visit nobody pays for: no customer bill, no vendor payout. */
export const isFreeRepeatVisit = (job: { isReopen?: boolean; billing?: string }): boolean => !!job.isReopen && job.billing === 'NO_CHARGE';

/**
 * Refuses to put money on a free repeat visit. Checked when the estimate is
 * written, so the customer never approves an amount that can't be billed, and
 * again when the bill is made. ₹0 papers are fine.
 */
export async function assertVisitCanBeBilled(serviceRequestId: unknown, total: number): Promise<void> {
  if (!serviceRequestId || total <= 0) return;
  const job = await ServiceRequestModel.findById(serviceRequestId).select('number isReopen billing').lean();
  if (job && isFreeRepeatVisit(job)) {
    throw new ConflictError(`${job.number} is a free repeat visit, so nothing can be charged on it. For other work, ask the office to book a new job.`, 'NO_CHARGE_JOB');
  }
}
