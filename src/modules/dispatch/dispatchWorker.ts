import mongoose from 'mongoose';
import { adoptMissedJobs, runDispatchWorkerOnce } from './dispatchQueue.service';

const ADOPT_EVERY_MS = 60_000;

/** Starts the background worker that assigns waiting jobs. Several servers may run it side by side. */
export function startDispatchWorker(intervalMs = 10_000): NodeJS.Timeout {
  let running = false;
  let adoptedAt = 0;
  const tick = async () => {
    // A slow round is never overtaken by the next one.
    if (running || mongoose.connection.readyState !== 1) return;
    running = true;
    try {
      if (Date.now() - adoptedAt >= ADOPT_EVERY_MS) {
        adoptedAt = Date.now();
        const added = await adoptMissedJobs();
        if (added) console.log(`[dispatch] ${added} job(s) added to the automatic queue`);
      }
      const { tried, assigned } = await runDispatchWorkerOnce();
      if (tried) console.log(`[dispatch] tried ${tried} job(s), assigned ${assigned}`);
    } catch (error) {
      console.error('[dispatch] worker round failed', error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => { void tick(); }, intervalMs);
  timer.unref();
  return timer;
}
