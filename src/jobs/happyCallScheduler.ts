import { ServiceRequestModel } from '../modules/service-requests/serviceRequests.model';
import { closePaidJobs } from '../modules/service-requests/jobLifecycle';
import { scheduleHappyCall } from '../modules/follow-up/happyCalls.service';
import { HappyCallModel } from '../modules/follow-up/happyCalls.model';
import { jobStatusesIn } from '../modules/customer-profiles/requestStatus';

// A happy call is made the moment a technician finishes, and a paid job closes
// at once. This hourly round only picks up what a restart in between left behind.

/** Older finished jobs are not called any more: nobody would remember the visit. */
const LOOK_BACK_MS = 3 * 24 * 60 * 60 * 1000;

export async function runHappyCallScheduler(now = new Date()): Promise<{ jobsClosed: number; happyCallsCreated: number }> {
  const jobsClosed = await closePaidJobs();
  const finished = await ServiceRequestModel.find({ status: { $in: jobStatusesIn('COMPLETED') }, completedAt: { $gte: new Date(now.getTime() - LOOK_BACK_MS) } }).select('_id').lean();
  const called = new Set((await HappyCallModel.find({ serviceRequestId: { $in: finished.map((job) => job._id) } }).select('serviceRequestId').lean()).map((call) => String(call.serviceRequestId)));
  const missing = finished.filter((job) => !called.has(String(job._id)));
  for (const job of missing) await scheduleHappyCall(String(job._id));
  if (jobsClosed || missing.length) console.log(`[happyCallScheduler] closed ${jobsClosed} paid job(s), created ${missing.length} happy call(s)`);
  return { jobsClosed, happyCallsCreated: missing.length };
}

export function startHappyCallSchedulerInterval(intervalMs = 60 * 60 * 1000): NodeJS.Timeout {
  const timer = setInterval(() => {
    runHappyCallScheduler().catch((err) => {
      console.error('[happyCallScheduler] failed', err);
    });
  }, intervalMs);
  timer.unref();
  return timer;
}
