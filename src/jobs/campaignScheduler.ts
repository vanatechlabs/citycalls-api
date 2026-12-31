import { processQueuedCampaignRecipients, queueDueScheduledCampaigns } from '../modules/marketing/campaigns.service';
import { sendDuePushCampaigns } from '../modules/notifications/pushCampaigns.service';
import { refreshFirebaseKeyIfStale } from '../modules/notifications/firebaseKey.service';
import { refreshConnectionsIfStale } from '../modules/config/connections.service';
import { planFestivalPushesIfDue } from '../modules/notifications/festivalAutopilot';

let running = false;

export async function runCampaignSchedulerOnce(): Promise<void> {
  if (running) return;
  running = true;
  try {
    // Keys and campaign names changed on another server copy (once a minute).
    await refreshConnectionsIfStale().catch((error) => console.error('[connections] refresh failed', error));
    await queueDueScheduledCampaigns();
    await processQueuedCampaignRecipients(100);
    // Picks up a Firebase key uploaded on another server copy (once a minute).
    await refreshFirebaseKeyIfStale().catch((error) => console.error('[firebase-key] refresh failed', error));
    // Festival autopilot: puts the next festival days' pushes on the schedule.
    await planFestivalPushesIfDue().catch((error) => console.error('[festival-autopilot] planning failed', error));
    // Admin push messages whose time has come (Admin → Notifications).
    await sendDuePushCampaigns();
  } catch (error) {
    console.error('[campaign-scheduler] cycle failed', error);
  } finally {
    running = false;
  }
}

export function startCampaignSchedulerInterval(): NodeJS.Timeout {
  void runCampaignSchedulerOnce();
  const timer = setInterval(() => void runCampaignSchedulerOnce(), 10_000);
  timer.unref();
  return timer;
}
