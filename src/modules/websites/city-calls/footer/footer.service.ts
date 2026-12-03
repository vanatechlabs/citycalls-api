import { ActorSnapshot } from '../../../../lib/actor';
import { footerDefault } from './footer.defaults';
import { CityCallsFooterModel, FOOTER_KEY } from './footer.model';
import { FooterContent } from './footer.validation';

// Saved footer, or the website's current one until it's first saved.
// Read-only: opening the admin page never writes.
export async function getFooter() {
  const doc = await CityCallsFooterModel.findOne({ key: FOOTER_KEY }).lean();
  if (!doc) return { ...footerDefault(), saved: false, updatedBy: null, updatedAt: null };
  return { ...footerDefault(), ...(doc.content as Partial<FooterContent>), saved: true, updatedBy: doc.updatedBy ?? null, updatedAt: doc.updatedAt };
}

export async function getPublicFooter(): Promise<FooterContent> {
  const doc = await CityCallsFooterModel.findOne({ key: FOOTER_KEY }).select('content').lean();
  return { ...footerDefault(), ...((doc?.content as Partial<FooterContent> | undefined) ?? {}) };
}

export async function updateFooter(content: FooterContent, actor: ActorSnapshot) {
  await CityCallsFooterModel.findOneAndUpdate(
    { key: FOOTER_KEY },
    { $set: { content, updatedBy: actor }, $setOnInsert: { key: FOOTER_KEY } },
    { upsert: true }
  );
  return getFooter();
}
