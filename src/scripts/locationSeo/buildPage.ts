import type { Area } from './areas';
import { homeText, homeVisit } from './homeVisits';
import type { ServiceCopy } from './services';
import { isHomeService, wordingFor, type Wording } from './wording';

export { PHONE, VISIT_CHARGE, WARRANTY_DAYS } from './wording';

// Builds the text and SEO of a seeded location page (a city) or sub location
// page (an area of a city). wording.ts has the sentences, this file the layout.

const META_TITLE_MAX = 60;
const META_DESCRIPTION_MAX = 160;
const KEYWORDS_MAX = 500;

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ul = (items: string[]) => `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;
const link = (path: string, text: string) => `<a href="${escapeHtml(path)}">${escapeHtml(text)}</a>`;
const join = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
export const slugify = (text: string) => text.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// The first option that fits, longest first.
const firstFit = (options: string[], max: number) => options.find((option) => option.length <= max) ?? options[options.length - 1].slice(0, max);

// alias: the place under its city's other name ("Sector 56 Gurgaon").
function keywords(copy: ServiceCopy, place: string, alias?: string) {
  const local = copy.shortKeywords.filter((k) => !k.endsWith('near me')).map((k) => `${k} ${place}`);
  const other = alias ? copy.shortKeywords.slice(0, 1).map((k) => `${k} ${alias}`) : [];
  const all = [...local, ...other, ...copy.longKeywords.map((k) => k.replace('{place}', place)), ...copy.shortKeywords].map((k) => k.toLowerCase());
  let text = '';
  for (const keyword of new Set(all)) {
    const next = text ? `${text}, ${keyword}` : keyword;
    if (next.length > KEYWORDS_MAX) break;
    text = next;
  }
  return text;
}

// The service's longer questions, asked for the place.
const localFaqs = (copy: ServiceCopy, place: string) => copy.localFaqs.map(([q, a]): [string, string] => [q.replace('{place}', place), a]);

// Five of the service's problems, starting at a different one per place.
const pickProblems = (copy: ServiceCopy, seed: number) =>
  Array.from({ length: 5 }, (_, i) => copy.problems[(seed + i) % copy.problems.length]);

interface PlaceText {
  // "Indirapuram", or the city itself.
  short: string;
  // "Indirapuram, Ghaziabad", or the city itself.
  full: string;
  seed: number;
  intro: string;
  coverage: string;
  tip?: string;
  reachAnswer: string;
  // The area's own advice for a visit; pages with it get localContent.
  visit?: string;
  // The place under its city's other name, for the keywords.
  alias?: string;
}

function standardContent(copy: ServiceCopy, place: PlaceText, { problem, standard, places, soon }: Wording) {
  const { short } = place;
  const faqs: [string, string][] = [
    standard.cost,
    [soon, place.reachAnswer],
    ...localFaqs(copy, short),
    ...copy.faqs,
    standard.promise,
  ];

  return [
    `<p>${place.intro}</p>`,
    `<h2>${escapeHtml(copy.repairTitle)} near you in ${short}</h2>`,
    `<p>${place.coverage}</p>`,
    `<h2>${standard.problemsHeading}</h2>`,
    ul(pickProblems(copy, place.seed).map((item) => problem(...item))),
    '<h2>What our service covers</h2>',
    ul(copy.work),
    ...(place.tip ? [`<h2>A tip for ${places} in ${short}</h2>`, `<p>${place.tip}</p>`] : []),
    `<h2>${escapeHtml(copy.repairTitle)} charges in ${short}</h2>`,
    `<p>${standard.charges}</p>`,
    '<h2>How to book</h2>',
    `<ol>${standard.steps.map((step) => `<li>${step}</li>`).join('')}</ol>`,
    '<h2>Frequently asked questions</h2>',
    ...faqs.map(([question, answer]) => `<h3>${question}</h3><p>${answer}</p>`),
  ].join('');
}

// Which wording a page gets, so neighbouring pages don't repeat each other.
const variant = <T>(options: T[], seed: number) => options[seed % options.length];

// Mostly about the area, with the shared parts (price, booking, warranty) kept
// short and worded differently from one area to the next: Google tends to skip
// pages that are copies of each other with only the place name changed.
function localContent(copy: ServiceCopy, place: PlaceText, visit: string, { problem, local, places, soon }: Wording) {
  const { short, seed } = place;
  // Two of the service's questions, a different pair from one area to the next.
  const questions = [...localFaqs(copy, short), ...copy.faqs];
  const step = 1 + (Math.floor(seed / questions.length) % (questions.length - 1));
  const serviceFaqs = [questions[seed % questions.length], questions[(seed + step) % questions.length]];
  const work = copy.work.map((_, i) => copy.work[(seed + i) % copy.work.length]).slice(0, 4);
  const faqs = [[soon, variant(local.sameDay, seed + 1)], ...serviceFaqs, variant(local.promises, seed)];

  return [
    `<p>${place.intro}</p>`,
    `<h2>${escapeHtml(copy.repairTitle)} for ${places} in ${short}</h2>`,
    `<p>${place.coverage}</p>`,
    `<h2>${variant(local.visitHeadings, seed)}</h2>`,
    `<p>${visit}</p>`,
    place.tip ? `<p>${place.tip}</p>` : '',
    `<h2>${variant(local.problemHeadings, seed)}</h2>`,
    ul(pickProblems(copy, seed).slice(0, 4).map((item) => problem(...item))),
    `<h2>${variant(local.workHeadings, seed)}</h2>`,
    ul(work),
    `<h2>${escapeHtml(copy.repairTitle)} charges in ${short}</h2>`,
    `<p>${variant(local.charges, seed)} ${variant(local.bookings, seed)}</p>`,
    '<h2>Frequently asked questions</h2>',
    ...faqs.map(([question, answer]) => `<h3>${question}</h3><p>${answer}</p>`),
  ].join('');
}

// Search description and keywords of a service's page for a city.
export function citySearchText(copy: ServiceCopy, city: City) {
  return {
    metaDescription: firstFit(wordingFor(copy, city.name).descriptions(city.name), META_DESCRIPTION_MAX),
    metaKeywords: keywords(copy, city.name, city.alsoCalled),
  };
}

function buildFields(copy: ServiceCopy, place: PlaceText) {
  const { short, full } = place;
  const words = wordingFor(copy, short);
  const title = `${copy.heading} in ${full}`;
  const content = place.visit ? localContent(copy, place, place.visit, words) : standardContent(copy, place, words);

  const metaTitle = firstFit([`${copy.heading} in ${full} | CityCalls`, `${copy.repairTitle} in ${full} | CityCalls`, `${copy.repairTitle} in ${full}`, `${copy.repairTitle} in ${short}`], META_TITLE_MAX);
  const metaDescription = firstFit(words.descriptions(full), META_DESCRIPTION_MAX);

  return {
    heroEyebrow: words.eyebrow,
    title,
    highlight: full,
    shortDescription: words.shortDescription(full),
    features: words.features,
    heroImageAlt: title,
    highlightedHeading: `${copy.repairTitle} at your doorstep in ${short}`,
    content,
    metaTitle,
    metaKeywords: keywords(copy, full.replace(',', ''), place.alias),
    metaDescription,
    ogTitle: `${title} | CityCalls`,
  };
}

export type BuiltPage = ReturnType<typeof buildFields>;

export interface ParentPage {
  slug: string;
  title: string;
  servicePath: string;
}

// An area's page. areaIndex varies what is shown between neighbouring pages;
// slugOf gives the URL part of a neighbouring area's page, or null when it has
// none to link to.
export function buildAreaPage(copy: ServiceCopy, area: Area, areaIndex: number, city: string, parent: ParentPage, slugOf: (name: string) => string | null, alsoCalled?: string): BuiltPage {
  const near = area.near.flatMap((name) => {
    const slug = slugOf(name);
    return slug ? [link(`/${parent.slug}/${slug}`, name)] : [];
  });
  const cityLink = link(`/${parent.slug}`, `${copy.repair} in ${city}${alsoCalled ? ` (${alsoCalled})` : ''}`);
  const words = wordingFor(copy, area.name);
  const visit = isHomeService(copy) ? homeVisit(copy.kind, city, area, areaIndex) : area.visit;
  return buildFields(copy, {
    short: area.name,
    // Not "Old Faridabad, Faridabad".
    full: area.full ?? (area.name.includes(city) ? area.name : `${area.name}, ${city}`),
    seed: areaIndex,
    visit,
    alias: alsoCalled && `${area.name} ${alsoCalled}`,
    intro: visit ? variant(words.intros(area.name), areaIndex) : words.lead(area.name),
    coverage: [
      isHomeService(copy) ? homeText(area.about) : area.about,
      ...(visit && !area.covers ? [] : [`We visit ${words.places} across ${area.covers ? join(area.covers) : area.name}.`]),
      near.length ? `We also cover nearby ${join(near)}, and ${visit ? 'more areas' : 'the rest of the city'} through our ${cityLink} page.` : `For more areas, see our ${cityLink} page.`,
    ].join(' '),
    tip: copy.tips[area.homes],
    reachAnswer: words.reach[area.homes],
  });
}

export interface City {
  name: string;
  // How its location pages may be spelt in admin.
  match?: RegExp;
  alsoCalled?: string;
  intro: string;
  // For Home Cleaning and Pest Control pages, when the intro is about appliances.
  homeIntro?: string;
  areas: string[];
}

// A city's page. Its areas get their own links from their sub location pages.
export function buildCityPage(copy: ServiceCopy, city: City, cityIndex: number, servicePath: string): BuiltPage {
  const words = wordingFor(copy, city.name);
  // A city's own text is about homes: not for offices, restaurants and villas.
  const about = !isHomeService(copy) ? `${city.intro} ` : copy.places ? '' : `${homeText(city.homeIntro ?? city.intro)} `;
  return buildFields(copy, {
    short: city.name,
    full: city.name,
    seed: cityIndex * 2,
    alias: city.alsoCalled,
    intro: words.lead(city.name).replace(copy.repair, link(servicePath, copy.repair)),
    coverage: city.areas.length ? `${about}We visit ${words.places} in ${join(city.areas)}, along with nearby localities.` : `We visit ${words.places} across ${city.name} and its nearby localities.`,
    tip: `${copy.tips.tower} ${copy.tips.house}`,
    reachAnswer: words.reach.city(city.name),
  });
}
