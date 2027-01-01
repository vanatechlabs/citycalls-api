import { runEstimateRecovery } from './modules/finance/estimateSync';
import { recoverGatewayPayments } from './modules/finance/gatewayPayments.service';
import { ensureAppIndexes } from './lib/ensureAppIndexes';
import http from 'http';
import { createApp } from './app';
import { connectDb } from './lib/db';
import { loadPermissionCache } from './lib/permissionCache';
import { loadStatusEngineCache } from './lib/statusEngine';
import { initRealtime } from './realtime';
import { startEscalationCheckInterval } from './jobs/escalationCheck';
import { startAcceptDeadlineInterval } from './lib/jobAcceptance';
import { startHappyCallSchedulerInterval } from './jobs/happyCallScheduler';
import { startCampaignSchedulerInterval } from './jobs/campaignScheduler';
import { startDispatchWorker } from './modules/dispatch/dispatchWorker';
import { AUTOMATIC_MIGRATIONS, runMigrations } from './migrations';
import { env } from './config/env';
import { upgradeRegistrationLifecycle } from './modules/registrations/registrationLifecycle.migration';
import { grantFormerlyAlwaysShownMenus, renameMenuAccessKeys } from './modules/users/menuAccessRename.migration';
import { grantAssignToOfficeRoles } from './modules/users/officeAssign.migration';
import { mergeSofaCleaningIntoHomeCleaning } from './modules/websites/city-calls/navbar/sofaCleaningMerge.migration';
import { addPropertyCleaningLinks } from './modules/websites/city-calls/navbar/propertyCleaningLinks.migration';
import { addPropertyCleaningPages } from './modules/websites/city-calls/pages/propertyCleaningPages.migration';
import { backfillCustomerProfiles } from './modules/customer-profiles/customerProfile.backfill';
import { cancelDuplicateActiveInvoices } from './modules/finance/duplicateInvoices.repair';
import { ensureBootstrapAdmin } from './modules/users/bootstrapAdmin';
import { loadConnections } from './modules/config/connections.service';
import { loadFirebaseKey } from './modules/notifications/firebaseKey.service';

async function main(): Promise<void> {
  await connectDb();
  // Clears old duplicate invoices first, so the one-invoice-per-job index can
  // be built. A failure here is logged, never fatal — same as the indexes.
  await cancelDuplicateActiveInvoices().catch((error) => console.error('[invoices] duplicate repair failed', error));
  await ensureAppIndexes();
  await upgradeRegistrationLifecycle();
  await renameMenuAccessKeys();
  await grantFormerlyAlwaysShownMenus();
  // (before the permission cache below is loaded)
  await grantAssignToOfficeRoles().catch((error) => console.error('[permissions] office assign grant failed', error));
  await mergeSofaCleaningIntoHomeCleaning();
  await addPropertyCleaningLinks().catch((error) => console.error('[navbar] property cleaning links failed', error));
  await addPropertyCleaningPages().catch((error) => console.error('[pages] property cleaning pages failed', error));
  await ensureBootstrapAdmin();
  // Before the permission / status caches load: migrations may add to both.
  await runMigrations(AUTOMATIC_MIGRATIONS);
  // Keys and campaign names saved in Admin → Settings.
  await loadConnections().catch((error) => console.error('[connections] load failed', error));
  // Firebase key uploaded in Admin → Notifications (phone pop-ups).
  await loadFirebaseKey().catch((error) => console.error('[firebase-key] load failed', error));
  const permissionCount = await loadPermissionCache();
  const transitionCount = await loadStatusEngineCache();

  const app = createApp();
  const httpServer = http.createServer(app);
  initRealtime(httpServer);
  startEscalationCheckInterval();
  startAcceptDeadlineInterval();
  startHappyCallSchedulerInterval();
  startCampaignSchedulerInterval();
  startDispatchWorker();
  const financeRecovery = setInterval(() => { void runEstimateRecovery().catch(error => console.error('[finance-recovery]', error)); }, 30000);
  financeRecovery.unref();
  const gatewayRecovery = setInterval(() => { void recoverGatewayPayments().catch(error => console.error('[gateway-recovery]', error)); }, 60000);
  gatewayRecovery.unref();
  void runEstimateRecovery().catch(error => console.error('[finance-recovery]', error));

  // Customer Section: one-time build of profiles from existing calls /
  // enquiries — in the background, so start-up doesn't wait on it.
  void backfillCustomerProfiles().catch((error) => console.error('[customer-profiles] backfill failed', error));

  httpServer.listen(env.port, () => {
    // ─── Startup Status ───────────────────────────────
    console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('  🚀  Server      : http://localhost:' + env.port);
    console.log('  🍃  MongoDB     : ✅ Connected');
    console.log('  🔌  Realtime    : ✅ Socket.IO active');
    console.log('  🔐  Permissions : ✅ ' + permissionCount + ' entries loaded');
    console.log('  🔁  Status Engine: ✅ ' + transitionCount + ' transitions loaded');

    if (env.cloudinary.enabled) {
      console.log('  ☁️   Cloudinary  : ✅ Connected (' + (env.cloudinary.cloudName || 'Active') + ')');
    } else {
      console.log('  ☁️   Cloudinary  : ❌ Not Configured');
    }

    console.log(`  🌱  Environment : ${env.nodeEnv}`);
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
  });
}

main().catch((err) => {
  console.error('[server] failed to start', err);
  process.exit(1);
});
