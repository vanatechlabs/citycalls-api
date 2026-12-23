import { NotFoundError } from '../../../lib/errors';
import { ISalonBanner, SalonBannerModel, SalonBannerStatus } from './salonBanner.model';

interface ListSalonBannersParams {
  q?: string;
  status?: SalonBannerStatus;
}

export async function listSalonBanners(params: ListSalonBannersParams) {
  const filter: Record<string, unknown> = {};

  if (params.status) filter.status = params.status;
  if (params.q) {
    const escapedQuery = params.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { tagLine: { $regex: escapedQuery, $options: 'i' } },
      { titleLine1: { $regex: escapedQuery, $options: 'i' } },
      { titleLine2: { $regex: escapedQuery, $options: 'i' } },
      { description: { $regex: escapedQuery, $options: 'i' } },
    ];
  }

  return SalonBannerModel.find(filter).sort({ sortOrder: 1, createdAt: 1 });
}

// What the customer app shows: active banners that have an image.
// A hidden button goes out as empty text: every app version, installs
// from before the switch existed included, draws no button for it.
function toPublicBanner(banner: ISalonBanner) {
  const json = banner.toJSON() as Record<string, unknown>;
  if (banner.showButton === false) json.buttonText = '';
  return json;
}

export async function listPublicSalonBanners() {
  const banners = await SalonBannerModel.find({ status: 'ACTIVE', image: { $exists: true, $ne: '' } })
    .sort({ sortOrder: 1, createdAt: 1 })
    .select('-status');
  return banners.map(toPublicBanner);
}

export async function getSalonBanner(id: string) {
  const banner = await SalonBannerModel.findById(id);
  if (!banner) throw new NotFoundError('Salon banner not found');
  return banner;
}

export async function createSalonBanner(data: Record<string, unknown>) {
  return SalonBannerModel.create(data);
}

export async function updateSalonBanner(id: string, data: Record<string, unknown>) {
  const banner = await SalonBannerModel.findByIdAndUpdate(id, data, {
    new: true,
    runValidators: true,
  });
  if (!banner) throw new NotFoundError('Salon banner not found');
  return banner;
}

// Bulk switch for the page. Showing again skips banners that have no
// saved button text: they have nothing to show, so they stay hidden.
export async function setAllSalonBannerButtons(showButton: boolean) {
  if (!showButton) {
    const result = await SalonBannerModel.updateMany({ showButton: { $ne: false } }, { $set: { showButton: false } });
    return { updated: result.modifiedCount, skipped: 0 };
  }
  const result = await SalonBannerModel.updateMany(
    { showButton: false, buttonText: { $nin: ['', null] } },
    { $set: { showButton: true } }
  );
  const skipped = await SalonBannerModel.countDocuments({ showButton: false });
  return { updated: result.modifiedCount, skipped };
}

export async function deleteSalonBanner(id: string) {
  const banner = await SalonBannerModel.findByIdAndDelete(id);
  if (!banner) throw new NotFoundError('Salon banner not found');
}
