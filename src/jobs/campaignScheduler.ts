import { processQueuedCampaignRecipients, queueDueScheduledCampaigns } from '../modules/marketing/campaigns.service';
import { sendDuePushCampaigns } from '../modules/notifications/pushCampaigns.service';
import { refreshFirebaseKeyIfStale } from '../modules/notifications/firebaseKey.service';

let running = false;

export async function runCampaignSchedulerOnce(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await queueDueScheduledCampaigns();
    await processQueuedCampaignRecipients(100);
    // Picks up a Firebase key uploaded on another server copy (once a minute).
    await refreshFirebaseKeyIfStale().catch((error) => console.error('[firebase-key] refresh failed', error));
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
