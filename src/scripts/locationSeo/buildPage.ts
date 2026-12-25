import type { Area } from './areas';
import type { ServiceCopy } from './services';

// Builds the text and SEO of a seeded location page (a city) or sub location
// page (an area of a city). Prices, warranty and payment terms repeat what the
// website already says — change them there first.
export const PHONE = '+91 74288 08884';
export const VISIT_CHARGE = '₹299';
export const WARRANTY_DAYS = 90;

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

function standardContent(copy: ServiceCopy, place: PlaceText) {
  const { short } = place;
  const faqs: [string, string][] = [
    [`How much does ${copy.repair} cost in ${short}?`, `The visit and inspection charge is ${VISIT_CHARGE}. The technician finds the fault and gives you a price for the repair and any parts before starting. If you go ahead, the visit charge is usually adjusted in the final bill.`],
    [`Can I get same-day ${copy.repair} in ${short}?`, place.reachAnswer],
    ...localFaqs(copy, short),
    ...copy.faqs,
    ['Is there a warranty on the repair?', `Yes, repairs come with a ${WARRANTY_DAYS}-day service warranty. If the same fault returns in that time, we inspect it again.`],
  ];

  return [
    `<p>${place.intro}</p>`,
    `<h2>${escapeHtml(copy.repairTitle)} near you in ${short}</h2>`,
    `<p>${place.coverage}</p>`,
    `<h2>Common ${copy.item} problems we fix</h2>`,
    ul(pickProblems(copy, place.seed).map(([problem, cause]) => `<strong>${problem}:</strong> usually ${cause}.`)),
    '<h2>What our service covers</h2>',
    ul(copy.work),
    ...(place.tip ? [`<h2>A tip for homes in ${short}</h2>`, `<p>${place.tip}</p>`] : []),
    `<h2>${escapeHtml(copy.repairTitle)} charges in ${short}</h2>`,
    `<p>You pay a ${VISIT_CHARGE} visit charge for the inspection. The repair price depends on the fault, the model and the parts needed, so the technician shares an estimate first and starts only after you approve it. You can pay by UPI, card, wallet or cash once the work is done.</p>`,
    '<h2>How to book</h2>',
    `<ol><li>Book online, call ${PHONE} or message us on WhatsApp.</li><li>Tell us the brand, the problem and a time that suits you.</li><li>A verified technician visits, finds the fault and gives you the price.</li><li>The repair is done at your home and tested in front of you.</li></ol>`,
    '<h2>Frequently asked questions</h2>',
    ...faqs.map(([question, answer]) => `<h3>${question}</h3><p>${answer}</p>`),
  ].join('');
}

// Which wording a page gets, so neighbouring pages don't repeat each other.
const variant = <T>(options: T[], seed: number) => options[seed % options.length];

// Mostly about the area, with the shared parts (price, booking, warranty) kept
// short and worded differently from one area to the next: Google tends to skip
// pages that are copies of each other with only the place name changed.
function localContent(copy: ServiceCopy, place: PlaceText, visit: string) {
  const { short, seed } = place;
  const problems = pickProblems(copy, seed).slice(0, 4).map(([problem, cause]) => `<strong>${problem}:</strong> usually ${cause}.`);
  // Two of the service's questions, a different pair from one area to the next.
  const questions = [...localFaqs(copy, short), ...copy.faqs];
  const step = 1 + (Math.floor(seed / questions.length) % (questions.length - 1));
  const serviceFaqs = [questions[seed % questions.length], questions[(seed + step) % questions.length]];
  const work = copy.work.map((_, i) => copy.work[(seed + i) % copy.work.length]).slice(0, 4);
  const charges = variant(
    [
      `The visit and inspection charge is ${VISIT_CHARGE}. Once the fault is found, you get a price for the repair and any parts, and work starts only if you say yes.`,
      `You first pay ${VISIT_CHARGE} for the visit. The rest depends on the fault, the model and the parts, and the technician tells you that figure before opening anything up for repair.`,
      `There is no fixed price for every ${copy.item} fault. A ${VISIT_CHARGE} visit covers the inspection, after which you see the full estimate and decide.`,
      `Inspection at home costs ${VISIT_CHARGE}. If you approve the estimate, that amount is usually adjusted in the final bill.`,
    ],
    seed
  );
  const booking = variant(
    [
      `Book online, call ${PHONE} or send a WhatsApp message with the brand and the problem. Pay by UPI, card, wallet or cash after the work is done.`,
      `To book, call or WhatsApp ${PHONE}, or use the form on this page. You can pay by cash, UPI, card or wallet once the ${copy.item} is working.`,
      `Share the brand, the fault and a time that suits you on ${PHONE} or through the booking form. Payment is taken after the repair, by UPI, card, wallet or cash.`,
    ],
    seed
  );
  const warranty = variant(
    [
      ['Is the repair covered by a warranty?', `Yes, for ${WARRANTY_DAYS} days. If the same fault comes back in that time, we inspect it again.`],
      [`What if my ${copy.item} stops working again?`, `Our repairs carry a ${WARRANTY_DAYS}-day service warranty. Call us with your booking details and we will check the same fault again.`],
      ['How long is the repair covered?', `The ${WARRANTY_DAYS}-day service warranty applies to every repair we complete. Keep your bill, as it has the date and details of the work.`],
    ],
    seed
  );
  const sameDay = variant(
    [
      `Often, yes. It depends on which technicians are free near ${short}, so an early call gives you the best chance.`,
      `Same-day slots are offered when a technician is free nearby. If none is left, we give you the next available time.`,
      `We try to. Call in the morning if it is urgent, and tell us if the ${copy.item} is unsafe to use.`,
    ],
    seed + 1
  );
  const about = `<p>${place.coverage}</p>`;
  const tip = place.tip ? `<p>${place.tip}</p>` : '';

  return [
    `<p>${place.intro}</p>`,
    `<h2>${escapeHtml(copy.repairTitle)} for homes in ${short}</h2>`,
    about,
    `<h2>${variant([`Before the technician visits you in ${short}`, `Planning a visit in ${short}`, `Good to know when booking from ${short}`], seed)}</h2>`,
    `<p>${visit}</p>`,
    tip,
    `<h2>${variant([`Common ${copy.item} problems we fix`, `What usually goes wrong with your ${copy.item}`, `Signs your ${copy.item} needs a repair`], seed)}</h2>`,
    ul(problems),
    `<h2>${variant(['What we do on the visit', 'Work we can do at home', 'What the service includes'], seed)}</h2>`,
    ul(work),
    `<h2>${escapeHtml(copy.repairTitle)} charges in ${short}</h2>`,
    `<p>${charges} ${booking}</p>`,
    '<h2>Frequently asked questions</h2>',
    ...[[`Can I get same-day ${copy.repair} in ${short}?`, sameDay], ...serviceFaqs, warranty].map(([question, answer]) => `<h3>${question}</h3><p>${answer}</p>`),
  ].join('');
}

function buildFields(copy: ServiceCopy, place: PlaceText) {
  const { short, full } = place;
  const title = `${copy.heading} in ${full}`;
  const content = place.visit ? localContent(copy, place, place.visit) : standardContent(copy, place);

  const metaTitle = firstFit([`${copy.heading} in ${full} | CityCalls`, `${copy.repairTitle} in ${full} | CityCalls`, `${copy.repairTitle} in ${full}`, `${copy.repairTitle} in ${short}`], META_TITLE_MAX);
  const lead = `Need ${copy.repair} in ${full}?`;
  const metaDescription = firstFit(
    [
      `${lead} Book a verified technician at home. Same-day slots, ${VISIT_CHARGE} visit charge, ${WARRANTY_DAYS}-day warranty. Call ${PHONE}.`,
      `${lead} Verified technician at home, ${VISIT_CHARGE} visit charge, ${WARRANTY_DAYS}-day warranty. Call ${PHONE}.`,
      `${lead} ${VISIT_CHARGE} visit charge, ${WARRANTY_DAYS}-day warranty. Call ${PHONE}.`,
    ],
    META_DESCRIPTION_MAX
  );

  return {
    heroEyebrow: 'Verified Technicians at Home',
    title,
    highlight: full,
    shortDescription: `Book ${copy.repair} at home in ${full}. A verified technician finds the fault, tells you the price first and repairs it at your doorstep.`,
    features: [
      { title: 'Verified', subtitle: 'Technicians' },
      { title: 'Same Day', subtitle: 'Service' },
      { title: VISIT_CHARGE, subtitle: 'Visit Charge' },
      { title: `${WARRANTY_DAYS}-Day`, subtitle: 'Warranty' },
    ],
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
  const intro = `Looking for ${copy.repair} in ${area.name}? CityCalls sends a verified technician to your home. ${copy.about}`;
  return buildFields(copy, {
    short: area.name,
    // Not "Old Faridabad, Faridabad".
    full: area.full ?? (area.name.includes(city) ? area.name : `${area.name}, ${city}`),
    seed: areaIndex,
    visit: area.visit,
    alias: alsoCalled && `${area.name} ${alsoCalled}`,
    intro: area.visit
      ? variant(
          [
            intro,
            `${copy.about} If you live in ${area.name}, a verified CityCalls technician can do it at your home.`,
            `CityCalls provides ${copy.repair} at home in ${area.name}, with a verified technician and a price you approve first. ${copy.about}`,
            `Need help with your ${copy.item} in ${area.name}? Tell us the problem and a verified technician comes to you. ${copy.about}`,
          ],
          areaIndex
        )
      : intro,
    coverage: [
      area.about,
      ...(area.visit && !area.covers ? [] : [area.covers ? `We visit homes across ${join(area.covers)}.` : `We visit homes across ${area.name}.`]),
      near.length ? `We also cover nearby ${join(near)}, and ${area.visit ? 'more areas' : 'the rest of the city'} through our ${cityLink} page.` : `For more areas, see our ${cityLink} page.`,
    ].join(' '),
    tip: copy.tips[area.homes],
    reachAnswer:
      area.homes === 'tower'
        ? `Same-day slots are offered when a technician is free nearby, so book early in the day. Please share your society, tower and flat number, and approve the visitor entry so the technician is not held up at the gate.`
        : `Same-day slots are offered when a technician is free nearby, so book early in the day. Please share your house number, floor and a landmark so the technician can find you quickly.`,
  });
}

export interface City {
  name: string;
  // How its location pages may be spelt in admin.
  match?: RegExp;
  alsoCalled?: string;
  intro: string;
  areas: string[];
}

// A city's page. Its areas get their own links from their sub location pages.
export function buildCityPage(copy: ServiceCopy, city: City, cityIndex: number, servicePath: string): BuiltPage {
  return buildFields(copy, {
    short: city.name,
    full: city.name,
    seed: cityIndex * 2,
    alias: city.alsoCalled,
    intro: `Looking for ${link(servicePath, copy.repair)} in ${city.name}? CityCalls sends a verified technician to your home. ${copy.about}`,
    coverage: city.areas.length ? `${city.intro} We visit homes in ${join(city.areas)}, along with nearby localities.` : `We visit homes across ${city.name} and its nearby localities.`,
    tip: `${copy.tips.tower} ${copy.tips.house}`,
    reachAnswer: `Same-day slots are offered when a technician is free near you in ${city.name}, so book early in the day. Share your full address and a landmark to save time.`,
  });
}
