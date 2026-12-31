import { markDispatchEnabled } from '../modules/dispatch/dispatchSettings';
import { visitWindow } from '../modules/dispatch/visitWindow';
import { HappyCallAttempt, HappyCallModel, IHappyCall } from '../modules/follow-up/happyCalls.model';
import { outcomeOfStatus } from '../modules/follow-up/happyCalls.service';
import { NotificationTemplateModel } from '../modules/notifications/notificationTemplates.model';
import { jobStatusesIn } from '../modules/customer-profiles/requestStatus';
import { closePaidJobs } from '../modules/service-requests/jobLifecycle';
import { ServiceRequestModel } from '../modules/service-requests/serviceRequests.model';
import type { Migration } from './runner';

/** Automatic assignment starts with the jobs booked from now on; what the office is already working on stays with the office. */
async function startAutomaticAssignment() {
  const settings = await markDispatchEnabled();
  return { mode: settings?.mode, from: settings?.enabledAt };
}

/** The office alert of the queue, on the Templates page like every other message. Rows somebody edited stay as they are. */
async function addDispatchTemplates() {
  let added = 0;
  for (const channel of ['IN_APP', 'PUSH'] as const) {
    const result = await NotificationTemplateModel.updateOne({ triggerKey: 'JOB_NOBODY_AVAILABLE', channel }, {
      $setOnInsert: {
        triggerKey: 'JOB_NOBODY_AVAILABLE', channel, active: true, variables: ['number', 'reason'],
        subjectTemplate: 'Job needs a technician', bodyTemplate: 'Nobody could be assigned automatically to job {{number}}. {{reason}}. Please assign it by hand.',
      },
    }, { upsert: true });
    added += result.upsertedCount;
  }
  return { added };
}

/** Gives calls from before the seven outcomes one of them, and turns the last call made into the first line of the list. */
async function backfillHappyCallOutcomes() {
  const calls = await HappyCallModel.find({ outcomeStatus: { $exists: false } })
    .select('status outcome reopenRequested escalationRequired customerSatisfaction remarks callDate performedBy nextFollowUpDate attempts').lean<IHappyCall[]>();
  for (let i = 0; i < calls.length; i += 500) {
    await HappyCallModel.bulkWrite(calls.slice(i, i + 500).map((call) => {
      const outcomeStatus = outcomeOfStatus(call);
      const made: HappyCallAttempt | null = call.callDate && outcomeStatus !== 'PENDING' && !call.attempts?.length
        ? { at: call.callDate, by: call.performedBy, outcomeStatus, remarks: call.remarks, customerSatisfaction: call.customerSatisfaction, nextFollowUpDate: call.nextFollowUpDate }
        : null;
      return { updateOne: { filter: { _id: call._id, outcomeStatus: { $exists: false } }, update: { $set: { outcomeStatus, ...(made ? { attempts: [made] } : {}) } }, timestamps: false } };
    }));
  }
  return { calls: calls.length };
}

/** Real start and end times for the visits still to come, read from their slot label, so clashes and late arrivals are noticed. */
async function backfillVisitTimes() {
  const jobs = await ServiceRequestModel.find({
    status: { $in: [...jobStatusesIn('UNASSIGNED'), ...jobStatusesIn('ASSIGNED'), ...jobStatusesIn('IN_PROGRESS')] },
    scheduledDate: { $exists: true }, scheduledSlot: { $exists: true }, slotStartAt: { $exists: false },
  }).select('scheduledDate scheduledSlot').lean();
  let known = 0;
  for (const job of jobs) {
    const window = await visitWindow(job.scheduledDate, job.scheduledSlot);
    if (!window.slotStartAt) continue;
    await ServiceRequestModel.updateOne({ _id: job._id, slotStartAt: { $exists: false }, scheduledSlot: job.scheduledSlot }, { $set: window }, { timestamps: false });
    known += 1;
  }
  return { jobs: jobs.length, known };
}

export const lifecycleMigrations: Migration[] = [
  { id: '2026-12-31-dispatch-start', description: 'Automatic assignment for jobs booked from now on', up: startAutomaticAssignment },
  { id: '2026-12-31-dispatch-templates', description: 'Office alert when nobody can take a job, on the Templates page', up: addDispatchTemplates },
  { id: '2026-12-31-happy-call-outcomes', description: 'Outcome and list of attempts for older happy calls', up: backfillHappyCallOutcomes },
  { id: '2026-12-31-close-paid-jobs', description: 'Paid jobs that still waited for a happy call are closed; the calls stay', up: async () => ({ closed: await closePaidJobs() }) },
  { id: '2026-12-31-visit-times', description: 'Real start and end times for open visits', up: backfillVisitTimes },
];
