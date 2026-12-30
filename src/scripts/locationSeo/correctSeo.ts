import { citySearchText } from './buildPage';
import { cityText, correctCityTypos } from './cities';
import { copyFor } from './services';

// Corrects the search text of location pages written by hand in admin, for
// "npm run seo:refresh". It changes only what is plainly wrong: slips of the
// pen, and the description and keywords the admin form fills in by itself,
// which are the same on every page. What the team wrote stays as it is, and
// a second run changes nothing.

const TEXT_FIELDS = ['location', 'title', 'highlight', 'shortDescription', 'heroImageAlt', 'highlightedHeading', 'metaTitle', 'metaDescription', 'ogTitle'] as const;
export const SEO_FIELDS = [...TEXT_FIELDS, 'metaKeywords'] as const;

type SeoField = (typeof SEO_FIELDS)[number];
type Page = Partial<Record<SeoField, string>> & { slug: string; pageType: string; serviceName: string };

// One page's own mistakes. Each applies only while the text is still the same.
const OWN_MISTAKES: { slug: string; field: SeoField; from: string; to: string }[] = [
  { slug: 'geyser-repair-services-in-noida', field: 'metaTitle', from: 'Repair Service in Noida | Doorstep Repair | CityCalls', to: 'Geyser Repair Service in Noida | Doorstep Repair | CityCalls' },
  { slug: 'home-appliance-repair-ghaziabad', field: 'ogTitle', from: 'Refrigerator Repair in Ghaziabad – Same-Day Service | CityCalls', to: 'Home Appliance Repair in Ghaziabad | CityCalls' },
  {
    slug: 'cockroach-control-in-delhi',
    field: 'metaDescription',
    from: 'Book doorstep cockroach control services in Delhi & NCR with CityCalls Odorless gel spray treatment for kitchens, homes & offices. Call +91 74288 08884',
    to: 'Book doorstep cockroach control services in Delhi & NCR with CityCalls. Odorless gel & spray for kitchens, homes & offices. Call +91 74288 08884.',
  },
];

// "noida" and "NOIDA" to "Noida", but not in web addresses.
const cityCapitals = (text: string) =>
  text.replace(/(?<![-/\w.@])(noida|delhi|ghaziabad|gurugram|faridabad)(?![-\w])/gi, (city) => city[0].toUpperCase() + city.slice(1).toLowerCase());

// "• : Cockroach Control … |" and a first letter lost while pasting.
const tidy = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/^[\s•:|–-]+|[\s•|–-]+$/g, '')
    .replace(/^ofa /, 'Sofa ')
    .replace(/^ook /, 'Book ');

const MAX_TITLE = 60;

const AUTOMATIC_DESCRIPTION = /^Book .+ with CityCalls\. Verified experts, same-day doorstep service, transparent pricing and a \d+-day warranty\.$/;
const AUTOMATIC_KEYWORDS = /^([^,]+) in [^,]+, \1 near me, best \1 [^,]+, citycalls [^,]+$/i;

export function seoCorrections(page: Page): Partial<Record<SeoField, string>> {
  const next: Partial<Record<SeoField, string>> = {};
  for (const field of TEXT_FIELDS) {
    const saved = page[field];
    if (saved) next[field] = cityCapitals(correctCityTypos(saved));
  }
  // Keywords pasted from a spreadsheet have tabs and new lines for commas.
  if (page.metaKeywords) next.metaKeywords = correctCityTypos(page.metaKeywords).trim().replace(/\s*[\t\n]\s*/g, ', ');
  if (next.metaTitle) next.metaTitle = tidy(next.metaTitle);
  // Google cuts a title after about 60 characters; it shows the site's name above it anyway.
  if (next.metaTitle && next.metaTitle.length > MAX_TITLE) next.metaTitle = next.metaTitle.replace(/ [|–-] CityCalls$/, '');
  if (next.metaDescription) next.metaDescription = tidy(next.metaDescription);
  // A search title pasted as the page's heading: "Kitchen Cleaning in Delhi | Deep Degreasing – CityCalls".
  if (next.title && / \| .*CityCalls$/.test(next.title)) next.title = next.title.split(' | ')[0];

  for (const { slug, field, from, to } of OWN_MISTAKES) if (page.slug === slug && next[field] === from) next[field] = to;

  const copy = page.pageType === 'SERVICE' ? copyFor(page.serviceName) : undefined;
  if (copy && next.location) {
    // The city as the page names it: "Delhi", not "Delhi NCR".
    const search = citySearchText(copy, cityText(next.location));
    if (!next.metaDescription || AUTOMATIC_DESCRIPTION.test(next.metaDescription)) next.metaDescription = search.metaDescription;
    if (!next.metaKeywords?.trim() || AUTOMATIC_KEYWORDS.test(next.metaKeywords.trim())) next.metaKeywords = search.metaKeywords;
  }

  return Object.fromEntries(Object.entries(next).filter(([field, value]) => value !== (page[field as SeoField] ?? '')));
}
