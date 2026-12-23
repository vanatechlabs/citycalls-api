import { NotFoundError } from '../../../lib/errors';
import { IHomeBanner, HomeBannerModel, HomeBannerStatus } from './homeBanner.model';

interface ListHomeBannersParams {
  q?: string;
  status?: HomeBannerStatus;
}

export async function listHomeBanners(params: ListHomeBannersParams) {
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

  return HomeBannerModel.find(filter).sort({ sortOrder: 1, createdAt: 1 });
}

// What the customer app shows: active banners that have an image.
// A hidden button goes out as empty text: every app version, installs
// from before the switch existed included, draws no button for it.
function toPublicBanner(banner: IHomeBanner) {
  const json = banner.toJSON() as Record<string, unknown>;
  if (banner.showButton === false) json.buttonText = '';
  return json;
}

export async function listPublicHomeBanners() {
  const banners = await HomeBannerModel.find({ status: 'ACTIVE', image: { $exists: true, $ne: '' } })
    .sort({ sortOrder: 1, createdAt: 1 })
    .select('-status');
  return banners.map(toPublicBanner);
}

export async function getHomeBanner(id: string) {
  const banner = await HomeBannerModel.findById(id);
  if (!banner) throw new NotFoundError('Home banner not found');
  return banner;
}

export async function createHomeBanner(data: Record<string, unknown>) {
  return HomeBannerModel.create(data);
}

export async function updateHomeBanner(id: string, data: Record<string, unknown>) {
  const banner = await HomeBannerModel.findByIdAndUpdate(id, data, {
    new: true,
    runValidators: true,
  });
  if (!banner) throw new NotFoundError('Home banner not found');
  return banner;
}

// Bulk switch for the page. Showing again skips banners that have no
// saved button text: they have nothing to show, so they stay hidden.
export async function setAllHomeBannerButtons(showButton: boolean) {
  if (!showButton) {
    const result = await HomeBannerModel.updateMany({ showButton: { $ne: false } }, { $set: { showButton: false } });
    return { updated: result.modifiedCount, skipped: 0 };
  }
  const result = await HomeBannerModel.updateMany(
    { showButton: false, buttonText: { $nin: ['', null] } },
    { $set: { showButton: true } }
  );
  const skipped = await HomeBannerModel.countDocuments({ showButton: false });
  return { updated: result.modifiedCount, skipped };
}

export async function deleteHomeBanner(id: string) {
  const banner = await HomeBannerModel.findByIdAndDelete(id);
  if (!banner) throw new NotFoundError('Home banner not found');
}
