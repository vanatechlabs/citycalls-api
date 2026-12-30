// After a deploy or a batch of new pages: tells the IndexNow search engines
// (Bing, Yandex, Naver, Seznam…; ChatGPT search and Copilot use Bing) about the
// website's pages, so they crawl them now instead of finding them one by one.
// Google doesn't take part: it reads the sitemap submitted in Search Console.
//
// It also removes the hand-written llms.txt that listed only Ghaziabad and
// Noida, so citycalls.in/llms.txt becomes the automatic one (llmsTxt.ts). Any
// other uploaded llms.txt is left alone. And it corrects the location pages'
// titles, descriptions and keywords (correctSeo.ts), and the dead links and
// slips in their text and schema (correctBody.ts); their addresses stay the same.
// Texts that promise a 30-day warranty get the real 90 days (correctWarranty.ts).
//
//   npm run seo:refresh:live                 (in the server's terminal)
// Options (after "--"):
//   --dry-run     show what would happen, change and send nothing
//   --days=7      only the pages changed in the last 7 days

import { createHash, randomBytes } from 'node:crypto';
import { env } from '../config/env';
import { resolveActor } from '../lib/actor';
import { connectDb, disconnectDb } from '../lib/db';
import type { Model } from 'mongoose';
import { BlogModel } from '../modules/websites/city-calls/blogs/blogs.model';
import { CityCallsFooterModel, FOOTER_KEY } from '../modules/websites/city-calls/footer/footer.model';
import { FaqModel } from '../modules/websites/city-calls/home-page/faq/faq.model';
import { KeyFeatureModel } from '../modules/websites/city-calls/home-page/key-features/keyFeatures.model';
import { LocationPageModel } from '../modules/websites/city-calls/location-pages/locationPage.model';
import { LLMS_FILE } from '../modules/websites/city-calls/seo-files/llmsTxt';
import { ServicePageModel } from '../modules/websites/city-calls/pages/servicePage.model';
import { SeoFileModel } from '../modules/websites/city-calls/seo-files/seoFile.model';
import { getSitemapEntries, WEBSITE_URL } from '../modules/websites/city-calls/sitemap/sitemap.service';
import { BODY_FIELDS, bodyCorrections, movedPath } from './locationSeo/correctBody';
import { SEO_FIELDS, seoCorrections } from './locationSeo/correctSeo';
import { warrantyCorrections } from './locationSeo/correctWarranty';
import { seedOptions } from './locationSeo/seedPage';

const TAG = '[seo:refresh]';
const INDEXNOW_URL = 'https://api.indexnow.org/indexnow';
const MAX_URLS_PER_POST = 10_000;
const OLD_LLMS_SHA256 = 'c9795022838d0498e97017f983aad8c891561730e8d7e2be14b84c685f62aa10';
// The website keeps a file (or its absence) for a minute.
const KEY_FILE_WAIT_MS = 90_000;

const { dryRun, option } = seedOptions();
const days = Number(option('days') ?? 0);

async function removeOldLlmsTxt() {
  const file = await SeoFileModel.findOne({ name: LLMS_FILE }).select('content').lean();
  if (!file) return console.log(`${TAG} ${LLMS_FILE}: automatic`);
  if (createHash('sha256').update(file.content).digest('hex') !== OLD_LLMS_SHA256) {
    return console.log(`${TAG} ${LLMS_FILE}: your uploaded file is kept. Delete it in Admin → SEO Manager → Advanced SEO to use the automatic one`);
  }
  if (!dryRun) await SeoFileModel.deleteOne({ _id: file._id });
  console.log(`${TAG} ${LLMS_FILE}: old file ${dryRun ? 'would be' : ''} removed, the automatic one takes over within a few minutes`.replace('  ', ' '));
}

// The footer is on every page: its links go straight to the page, not through a redirect.
async function correctFooterLinks(published: ReadonlySet<string>) {
  const footer = await CityCallsFooterModel.findOne({ key: FOOTER_KEY }).select('content.services').lean();
  const links = (footer?.content.services ?? []) as { label: string; href: string }[];
  for (const [i, { label, href }] of links.entries()) {
    const to = movedPath(href, published);
    if (to === href) continue;
    if (!dryRun) await CityCallsFooterModel.updateOne({ key: FOOTER_KEY, [`content.services.${i}.href`]: href }, { $set: { [`content.services.${i}.href`]: to } });
    console.log(`${TAG} footer link "${label}" ${dryRun ? 'would be ' : ''}corrected: ${href} → ${to}`);
  }
}

async function correctWarranties() {
  const texts = [
    ['home page feature', KeyFeatureModel],
    ['home page question', FaqModel],
    ['service page', ServicePageModel],
    ['location page', LocationPageModel],
    ['blog', BlogModel],
  ] as unknown as [string, Model<Record<string, unknown>>][];
  for (const [kind, records] of texts) {
    for (const record of await records.find().lean<Record<string, unknown>[]>()) {
      const changes = warrantyCorrections(record);
      if (Object.keys(changes).length === 0) continue;
      if (!dryRun) await records.updateOne({ _id: record._id }, { $set: changes });
      console.log(`${TAG} ${kind} "${record.slug ?? record.title ?? record.question}": warranty ${dryRun ? 'would be ' : ''}corrected to 90 days`);
    }
  }
}

// Shown by --dry-run in place of a whole page text or schema.
const BODY_NOTES: Record<string, string> = {
  content: 'links and slips in the page text',
  schemaMarkup: "addresses, or a schema or rating that isn't this page's",
};

async function correctLocationPages(published: ReadonlySet<string>) {
  const pages = await LocationPageModel.find().select(['slug', 'pageType', 'serviceName', ...SEO_FIELDS, ...BODY_FIELDS]).lean();
  let corrected = 0;
  for (const page of pages) {
    const changes = { ...seoCorrections(page), ...bodyCorrections(page, published) };
    if (Object.keys(changes).length === 0) continue;
    corrected += 1;
    // "Updated by" is left as it is: the seeds rewrite pages last saved by "System".
    if (!dryRun) await LocationPageModel.updateOne({ _id: page._id }, { $set: changes });
    console.log(`${TAG} /${page.slug} ${dryRun ? 'would be ' : ''}corrected: ${Object.keys(changes).join(', ')}`);
    if (dryRun) for (const [field, value] of Object.entries(changes)) console.log(`      ${field}: ${BODY_NOTES[field] ?? value}`);
  }
  console.log(`${TAG} location pages: ${corrected} of ${pages.length} ${dryRun ? 'would be ' : ''}corrected`);
}

// IndexNow asks for a file named after the key, at the site's root, as proof
// that the website is ours. It is kept as one of the SEO files.
async function indexNowKey() {
  const saved = (await SeoFileModel.find({ name: /^[a-f0-9]{32}\.txt$/ }).select('name content').lean()).find((f) => f.name === `${f.content}.txt`);
  if (saved || dryRun) return saved?.content ?? '';
  const key = randomBytes(16).toString('hex');
  await SeoFileModel.create({ name: `${key}.txt`, content: key, sizeBytes: key.length, updatedBy: await resolveActor() });
  return key;
}

async function waitForKeyFile(key: string) {
  const deadline = Date.now() + KEY_FILE_WAIT_MS;
  while (Date.now() < deadline) {
    const body = await fetch(`${WEBSITE_URL}/${key}.txt`, { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.text() : ''), () => '');
    if (body.trim() === key) return;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error(`${WEBSITE_URL} does not serve the IndexNow key file yet. Is the website deployed? Run this again in a few minutes.`);
}

async function submit(key: string, urlList: string[]) {
  const response = await fetch(INDEXNOW_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: new URL(WEBSITE_URL).host, key, keyLocation: `${WEBSITE_URL}/${key}.txt`, urlList }),
    signal: AbortSignal.timeout(60_000),
  });
  // 200: received. 202: received, the key file is still being checked.
  if (response.status !== 200 && response.status !== 202) {
    throw new Error(`IndexNow answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  console.log(`${TAG} IndexNow: ${urlList.length} pages sent (${response.status})`);
}

async function main() {
  if (!dryRun && env.nodeEnv !== 'production') throw new Error('Only for the live site. Locally, use --dry-run.');
  if (!Number.isInteger(days) || days < 0) throw new Error('--days must be a whole number, e.g. --days=7');
  await connectDb();
  await removeOldLlmsTxt();
  const published = new Set((await getSitemapEntries()).map((entry) => entry.path));
  await correctFooterLinks(published);
  await correctLocationPages(published);
  await correctWarranties();

  const since = days ? Date.now() - days * 24 * 60 * 60 * 1000 : 0;
  const entries = (await getSitemapEntries()).filter((entry) => entry.lastModified.getTime() >= since);
  const urls = entries.map((entry) => `${WEBSITE_URL}${entry.path === '/' ? '' : entry.path}`);
  const groups = new Map<string, number>();
  for (const { group } of entries) groups.set(group, (groups.get(group) ?? 0) + 1);
  console.log(`${TAG} pages: ${[...groups].map(([group, count]) => `${group} ${count}`).join(', ') || 'none changed'}`);
  if (urls.length === 0) return;

  const key = await indexNowKey();
  if (dryRun) return console.log(`${TAG} DRY RUN, nothing changed or sent: ${urls.length} pages would go to IndexNow`);
  await waitForKeyFile(key);
  for (let i = 0; i < urls.length; i += MAX_URLS_PER_POST) await submit(key, urls.slice(i, i + MAX_URLS_PER_POST));
  console.log(`${TAG} done. For Google: submit ${WEBSITE_URL}/sitemap.xml in Search Console`);
}

main()
  .catch((error) => {
    console.error(`${TAG} failed:`, error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => disconnectDb());
