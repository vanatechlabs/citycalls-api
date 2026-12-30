// Corrects the page text and the pasted schema of location pages written by
// hand in admin, for "npm run seo:refresh": links and addresses that no longer
// open, and slips of the pen. Nothing else in the text changes, and a second
// run changes nothing.

export type BodyField = 'content' | 'schemaMarkup';
export const BODY_FIELDS: readonly BodyField[] = ['content', 'schemaMarkup'];

// Addresses that never existed or have moved → the page meant.
const MOVED: Record<string, string> = {
  '/home-appliance-repair-cleaning-delhi': '/home-services-in-delhi',
  '/microwave-repair-in-delhi': '/microwave-oven-services-in-delhi',
  '/home-services-in-gurugram': '/home-appliance-repair-gurugram',
  '/ac-repair-in-noida': '/ac-repair-service-in-noida',
  '/chimney-repair-in-noida': '/chimney-repair-services-in-noida',
  '/geyser-repair-in-noida': '/geyser-repair-services-in-noida',
  '/microwave-repair-in-noida': '/microwave-oven-services-in-noida',
  '/pest-control-services-in-noida': '/general-pest-control-in-noida',
  '/ro-repair-in-noida': '/ro-repair-service-in-noida',
  '/sofa-deep-cleaning-in-noida': '/sofa-shampooing-in-noida',
  '/termite-control-services-in-noida': '/termite-control-in-noida',
  '/tv-repair-in-noida': '/television-repair-services-in-noida',
  '/washing-machine-repair-in-noida': '/washing-machine-repair-noida',
  '/services/ac-service': '/services/ac-repair-in-delhi-ncr',
};

// One page's own slips. Each applies only while the text is still the same.
const OWN_SLIPS: { slug: string; from: string; to: string }[] = [
  { slug: 'mosquito-control-in-delhi', from: '<b>H3: 6. Which', to: '<b>6. Which' },
  { slug: 'home-services-in-delhi', from: 'in Delh</b>i should', to: 'in Delhi</b> should' },
  { slug: 'termite-control-in-delh', from: 'West Delh</b>i:', to: 'West Delhi</b>:' },
  { slug: 'home-cleaning-service-delhi', from: 'services in delhi</a>', to: 'services in Delhi</a>' },
  { slug: 'home-appliance-repair-ghaziabad', from: '**Services include:**', to: '<strong>Services include:</strong>' },
  { slug: 'home-appliance-repair-ghaziabad', from: 'clean look.Our sofa', to: 'clean look. Our sofa' },
  { slug: 'home-appliance-repair-services-in-faridabad', from: 'daily chores.CityCalls', to: 'daily chores. CityCalls' },
  { slug: 'geyser-repair-in-ghaziabad', from: 'geyser not heating repair ghaziabad</a>', to: 'geyser not heating repair in Ghaziabad</a>' },
  { slug: 'home-appliance-repair-gurugram', from: 'geyser repair service in gurugram </a></b>calls', to: 'geyser repair service in Gurugram</a></b> calls' },
  { slug: 'home-appliance-repair-gurugram', from: 'chimney repair service in gurugram,</a>', to: 'chimney repair service in Gurugram,</a>' },
];

// A footnote left over from a copied answer: [<a href="https://citycalls.in/#:~:text=…">1</a>]
const FOOTNOTE = /\s*\[<a [^>]*href="https:\/\/citycalls\.in\/#:~:text=[^"]*"[^>]*>\d+<\/a>\]/g;
// The home page without https (a dead link inside a page), or by its www or http address, which redirect.
const HOME_LINK = /href="(?:https?:\/\/)?(?:www\.)?citycalls\.in\/?"/gi;

// The path of a moved address. `published`: every path of the website, so a
// link never points to a page that isn't there, nor away from one that is.
export function movedPath(path: string, published: ReadonlySet<string>): string {
  const to = MOVED[path];
  return to && published.has(to) && !published.has(path) ? to : path;
}

const correctContent = (slug: string, saved: string, published: ReadonlySet<string>) => {
  let text = saved;
  for (const slip of OWN_SLIPS) if (slip.slug === slug) text = text.replace(slip.from, slip.to);
  return text
    .replace(FOOTNOTE, '')
    .replace(HOME_LINK, 'href="https://citycalls.in/"')
    .replace(/href="(https:\/\/citycalls\.in)?(\/[^"#?]*)/g, (_all, site = '', path) => `href="${site}${movedPath(path, published)}`);
};

const correctSchema = (slug: string, saved: string, published: ReadonlySet<string>) => {
  // The whole schema of Home Deep Cleaning, pasted on this page. Without one,
  // the website writes the page's own.
  if (slug === 'kitchen-cleaning-services-in-ghaziabad' && saved.includes('/home-deep-cleaning-in-ghaziabad#service')) return '';
  const rating = String.raw`"aggregateRating"\s*:\s*\{[^{}]*\}`;
  return (
    saved
      .replace(/https?:\/\/(?:www\.)?citycalls\.in(\/[^"#?\s]*)?/g, (_all, path = '') => `https://citycalls.in${movedPath(path, published)}`)
      // Google allows a rating in the schema only when the page shows it; these pages show none.
      .replace(new RegExp(String.raw`,\s*${rating}|${rating}\s*,`, 'g'), '')
  );
};

export function bodyCorrections(page: { slug: string } & Partial<Record<BodyField, string>>, published: ReadonlySet<string>) {
  const next: Partial<Record<BodyField, string>> = {};
  const content = page.content && correctContent(page.slug, page.content, published);
  if (content && content !== page.content) next.content = content;
  const schema = page.schemaMarkup && correctSchema(page.slug, page.schemaMarkup, published);
  if (schema !== undefined && schema !== page.schemaMarkup) next.schemaMarkup = schema;
  return next;
}
