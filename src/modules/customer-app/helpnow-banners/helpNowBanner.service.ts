import { NotFoundError } from '../../../lib/errors';
import { IHelpNowBanner, HelpNowBannerModel, HelpNowBannerStatus } from './helpNowBanner.model';

interface ListHelpNowBannersParams {
  q?: string;
  status?: HelpNowBannerStatus;
}

export async function listHelpNowBanners(params: ListHelpNowBannersParams) {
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

  return HelpNowBannerModel.find(filter).sort({ sortOrder: 1, createdAt: 1 });
}

// What the customer app shows: active banners that have an image.
// A hidden button goes out as empty text: every app version, installs
// from before the switch existed included, draws no button for it.
function toPublicBanner(banner: IHelpNowBanner) {
  const json = banner.toJSON() as Record<string, unknown>;
  if (banner.showButton === false) json.buttonText = '';
  return json;
}

export async function listPublicHelpNowBanners() {
  const banners = await HelpNowBannerModel.find({ status: 'ACTIVE', image: { $exists: true, $ne: '' } })
    .sort({ sortOrder: 1, createdAt: 1 })
    .select('-status');
  return banners.map(toPublicBanner);
}

export async function getHelpNowBanner(id: string) {
  const banner = await HelpNowBannerModel.findById(id);
  if (!banner) throw new NotFoundError('HelpNow banner not found');
  return banner;
}

export async function createHelpNowBanner(data: Record<string, unknown>) {
  return HelpNowBannerModel.create(data);
}

export async function updateHelpNowBanner(id: string, data: Record<string, unknown>) {
  const banner = await HelpNowBannerModel.findByIdAndUpdate(id, data, {
    new: true,
    runValidators: true,
  });
  if (!banner) throw new NotFoundError('HelpNow banner not found');
  return banner;
}

// Bulk switch for the page. Showing again skips banners that have no
// saved button text: they have nothing to show, so they stay hidden.
export async function setAllHelpNowBannerButtons(showButton: boolean) {
  if (!showButton) {
    const result = await HelpNowBannerModel.updateMany({ showButton: { $ne: false } }, { $set: { showButton: false } });
    return { updated: result.modifiedCount, skipped: 0 };
  }
  const result = await HelpNowBannerModel.updateMany(
    { showButton: false, buttonText: { $nin: ['', null] } },
    { $set: { showButton: true } }
  );
  const skipped = await HelpNowBannerModel.countDocuments({ showButton: false });
  return { updated: result.modifiedCount, skipped };
}

export async function deleteHelpNowBanner(id: string) {
  const banner = await HelpNowBannerModel.findByIdAndDelete(id);
  if (!banner) throw new NotFoundError('HelpNow banner not found');
}
