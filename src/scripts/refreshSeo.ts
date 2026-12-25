// After a deploy or a batch of new pages: tells the IndexNow search engines
// (Bing, Yandex, Naver, Seznam…; ChatGPT search and Copilot use Bing) about the
// website's pages, so they crawl them now instead of finding them one by one.
// Google doesn't take part: it reads the sitemap submitted in Search Console.
//
// It also removes the hand-written llms.txt that listed only Ghaziabad and
// Noida, so citycalls.in/llms.txt becomes the automatic one (llmsTxt.ts). Any
// other uploaded llms.txt is left alone. And it corrects "Gaziabad" and "Delh"
// in the text of the location pages; their addresses stay the same.
//
//   npm run seo:refresh:live                 (in the server's terminal)
// Options (after "--"):
//   --dry-run     show what would happen, change and send nothing
//   --days=7      only the pages changed in the last 7 days

import { createHash, randomBytes } from 'node:crypto';
import { env } from '../config/env';
import { resolveActor } from '../lib/actor';
import { connectDb, disconnectDb } from '../lib/db';
import { LocationPageModel } from '../modules/websites/city-calls/location-pages/locationPage.model';
import { LLMS_FILE } from '../modules/websites/city-calls/seo-files/llmsTxt';
import { SeoFileModel } from '../modules/websites/city-calls/seo-files/seoFile.model';
import { getSitemapEntries, WEBSITE_URL } from '../modules/websites/city-calls/sitemap/sitemap.service';
import { correctCityTypos } from './locationSeo/cities';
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

const TEXT_FIELDS = [
  'location', 'title', 'highlight', 'shortDescription', 'heroImageAlt', 'highlightedHeading',
  'metaTitle', 'metaDescription', 'metaKeywords', 'ogTitle',
] as const;

async function fixCitySpelling() {
  const pages = await LocationPageModel.find().select(['slug', ...TEXT_FIELDS]).lean();
  for (const page of pages) {
    const changed = TEXT_FIELDS.filter((field) => page[field] && correctCityTypos(page[field]) !== page[field]);
    if (changed.length === 0) continue;
    // "Updated by" is left as it is: the seeds rewrite pages last saved by "System".
    if (!dryRun) await LocationPageModel.updateOne({ _id: page._id }, { $set: Object.fromEntries(changed.map((field) => [field, correctCityTypos(page[field])])) });
    console.log(`${TAG} /${page.slug}: city spelling ${dryRun ? 'would be ' : ''}corrected to "${correctCityTypos(page.location)}" (${changed.join(', ')})`);
  }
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
  await fixCitySpelling();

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
