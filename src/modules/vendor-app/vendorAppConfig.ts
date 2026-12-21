import { VendorAppConfigModel } from './vendorApp.model';

// In-memory copy of the partner-app settings, so sync callers (the job
// accept window) can read the office's value without a DB round trip.
// Refreshed at start-up, on every save and by the accept-deadline sweep.
let cached: { acceptMinutes?: number } = {};

export function cachedAcceptMinutes(): number | undefined {
  return cached.acceptMinutes;
}

export async function refreshVendorAppConfigCache(): Promise<void> {
  const config = await VendorAppConfigModel.findOne({ key: 'default' }).select('acceptMinutes').lean();
  cached = { acceptMinutes: config?.acceptMinutes ?? undefined };
}

export async function getOrCreateVendorAppConfig() {
  return VendorAppConfigModel.findOneAndUpdate(
    { key: 'default' },
    { $setOnInsert: { key: 'default', signupsOpen: true, banners: [] } },
    { upsert: true, new: true },
  );
}
