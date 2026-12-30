import type { HomeServiceCopy } from './homeServices';
import type { HomeType, ServiceCopy } from './services';

// The sentences around a service's own text: an appliance is repaired, a home
// is cleaned and pests are treated, each with its own price and warranty.
// Lists are variants: neighbouring areas get different ones. Prices, warranty
// and payment terms repeat what the website already says — change them there
// first.
export const PHONE = '+91 74288 08884';
export const VISIT_CHARGE = '₹299';
export const WARRANTY_DAYS = 90;

type Question = [question: string, answer: string];

export interface Wording {
  eyebrow: string;
  // Who the service is for: "homes", "offices and shops".
  places: string;
  // The question about getting a slot soon; answered by reach or sameDay.
  soon: string;
  // First sentence of a page; the first one is the usual one.
  lead: (place: string) => string;
  intros: (area: string) => string[];
  shortDescription: (place: string) => string;
  // Search descriptions, longest first.
  descriptions: (place: string) => string[];
  features: { title: string; subtitle: string }[];
  // When someone can come, by kind of home, or anywhere in a city.
  reach: Record<HomeType, string> & { city: (city: string) => string };
  problem: (problem: string, detail: string) => string;
  // The fuller text of a city.
  standard: {
    problemsHeading: string;
    cost: Question;
    charges: string;
    steps: string[];
    promise: Question;
  };
  // The shorter text of an area.
  local: {
    visitHeadings: string[];
    problemHeadings: string[];
    workHeadings: string[];
    charges: string[];
    bookings: string[];
    promises: Question[];
    sameDay: string[];
  };
}

function repairWording(copy: ServiceCopy, short: string): Wording {
  const usually = `Same-day slots are offered when a technician is free nearby, so book early in the day.`;
  return {
    eyebrow: 'Verified Technicians at Home',
    places: 'homes',
    soon: `Can I get same-day ${copy.repair} in ${short}?`,
    lead: (place) => `Looking for ${copy.repair} in ${place}? CityCalls sends a verified technician to your home. ${copy.about}`,
    intros: (area) => [
      `Looking for ${copy.repair} in ${area}? CityCalls sends a verified technician to your home. ${copy.about}`,
      `${copy.about} If you live in ${area}, a verified CityCalls technician can do it at your home.`,
      `CityCalls provides ${copy.repair} at home in ${area}, with a verified technician and a price you approve first. ${copy.about}`,
      `Need help with your ${copy.item} in ${area}? Tell us the problem and a verified technician comes to you. ${copy.about}`,
    ],
    shortDescription: (place) => `Book ${copy.repair} at home in ${place}. A verified technician finds the fault, tells you the price first and repairs it at your doorstep.`,
    descriptions: (place) => {
      const lead = `Need ${copy.repair} in ${place}?`;
      return [
        `${lead} Book a verified technician at home. Same-day slots, ${VISIT_CHARGE} visit charge, ${WARRANTY_DAYS}-day warranty. Call ${PHONE}.`,
        `${lead} Verified technician at home, ${VISIT_CHARGE} visit charge, ${WARRANTY_DAYS}-day warranty. Call ${PHONE}.`,
        `${lead} ${VISIT_CHARGE} visit charge, ${WARRANTY_DAYS}-day warranty. Call ${PHONE}.`,
      ];
    },
    features: [
      { title: 'Verified', subtitle: 'Technicians' },
      { title: 'Same Day', subtitle: 'Service' },
      { title: VISIT_CHARGE, subtitle: 'Visit Charge' },
      { title: `${WARRANTY_DAYS}-Day`, subtitle: 'Warranty' },
    ],
    reach: {
      tower: `${usually} Please share your society, tower and flat number, and approve the visitor entry so the technician is not held up at the gate.`,
      house: `${usually} Please share your house number, floor and a landmark so the technician can find you quickly.`,
      city: (city) => `Same-day slots are offered when a technician is free near you in ${city}, so book early in the day. Share your full address and a landmark to save time.`,
    },
    problem: (problem, cause) => `<strong>${problem}:</strong> usually ${cause}.`,
    standard: {
      problemsHeading: `Common ${copy.item} problems we fix`,
      cost: [`How much does ${copy.repair} cost in ${short}?`, `The visit and inspection charge is ${VISIT_CHARGE}. The technician finds the fault and gives you a price for the repair and any parts before starting. If you go ahead, the visit charge is usually adjusted in the final bill.`],
      charges: `You pay a ${VISIT_CHARGE} visit charge for the inspection. The repair price depends on the fault, the model and the parts needed, so the technician shares an estimate first and starts only after you approve it. You can pay by UPI, card, wallet or cash once the work is done.`,
      steps: [`Book online, call ${PHONE} or message us on WhatsApp.`, 'Tell us the brand, the problem and a time that suits you.', 'A verified technician visits, finds the fault and gives you the price.', 'The repair is done at your home and tested in front of you.'],
      promise: ['Is there a warranty on the repair?', `Yes, repairs come with a ${WARRANTY_DAYS}-day service warranty. If the same fault returns in that time, we inspect it again.`],
    },
    local: {
      visitHeadings: [`Before the technician visits you in ${short}`, `Planning a visit in ${short}`, `Good to know when booking from ${short}`],
      problemHeadings: [`Common ${copy.item} problems we fix`, `What usually goes wrong with your ${copy.item}`, `Signs your ${copy.item} needs a repair`],
      workHeadings: ['What we do on the visit', 'Work we can do at home', 'What the service includes'],
      charges: [
        `The visit and inspection charge is ${VISIT_CHARGE}. Once the fault is found, you get a price for the repair and any parts, and work starts only if you say yes.`,
        `You first pay ${VISIT_CHARGE} for the visit. The rest depends on the fault, the model and the parts, and the technician tells you that figure before opening anything up for repair.`,
        `There is no fixed price for every ${copy.item} fault. A ${VISIT_CHARGE} visit covers the inspection, after which you see the full estimate and decide.`,
        `Inspection at home costs ${VISIT_CHARGE}. If you approve the estimate, that amount is usually adjusted in the final bill.`,
      ],
      bookings: [
        `Book online, call ${PHONE} or send a WhatsApp message with the brand and the problem. Pay by UPI, card, wallet or cash after the work is done.`,
        `To book, call or WhatsApp ${PHONE}, or use the form on this page. You can pay by cash, UPI, card or wallet once the ${copy.item} is working.`,
        `Share the brand, the fault and a time that suits you on ${PHONE} or through the booking form. Payment is taken after the repair, by UPI, card, wallet or cash.`,
      ],
      promises: [
        ['Is the repair covered by a warranty?', `Yes, for ${WARRANTY_DAYS} days. If the same fault comes back in that time, we inspect it again.`],
        [`What if my ${copy.item} stops working again?`, `Our repairs carry a ${WARRANTY_DAYS}-day service warranty. Call us with your booking details and we will check the same fault again.`],
        ['How long is the repair covered?', `The ${WARRANTY_DAYS}-day service warranty applies to every repair we complete. Keep your bill, as it has the date and details of the work.`],
      ],
      sameDay: [
        `Often, yes. It depends on which technicians are free near ${short}, so an early call gives you the best chance.`,
        `Same-day slots are offered when a technician is free nearby. If none is left, we give you the next available time.`,
        `We try to. Call in the morning if it is urgent, and tell us if the ${copy.item} is unsafe to use.`,
      ],
    },
  };
}

// Shared by the services done in any home.
const AT_HOME = {
  spot: 'home',
  slots: 'Same-day slots, ',
  fast: { title: 'Same Day', subtitle: 'Service' },
  soon: (repair: string, place: string) => `Can I get same-day ${repair} in ${place}?`,
  workHeading: 'Work done at your home',
  reach: {
    tower: 'Same-day slots are offered when an expert is free nearby, so book early in the day. Please share your society, tower and flat number, and approve the visitor entry in time.',
    house: 'Same-day slots are offered when an expert is free nearby, so book early in the day. Please share your house number, floor and a landmark.',
    city: (city: string) => `Same-day slots are offered when an expert is free near you in ${city}, so book early in the day. Share your full address and a landmark to save time.`,
  },
  sameDay: (place: string, urgent: string) => [
    `Often, yes. It depends on who is free near ${place}, so an early call gives you the best chance.`,
    `Same-day slots are offered when an expert is free nearby. If none is left, we give you the next available time.`,
    `We try to. ${urgent}`,
  ],
};

// What differs between the kinds of service.
const HOME_WORDS = {
  cleaning: {
    ...AT_HOME,
    eyebrow: 'Trained Cleaners at Your Home',
    who: 'a trained cleaner',
    team: { title: 'Trained', subtitle: 'Cleaners' },
    brings: 'with the machines and products needed',
    short: 'A trained cleaner arrives with machines and products, confirms the price first and cleans at your doorstep.',
    problemsHeading: (item: string) => `What we clean in your ${item}`,
    problemHeadings: (item: string) => [`What we clean and how`, `Where your ${item} needs the most care`, `Common ${item} cleaning needs`],
    details: 'the size, the condition and a photo if you have one',
    check: 'looks at the work and confirms the price',
    finish: 'The cleaning is done at your home, and you check the result before paying.',
    done: 'the cleaning is done',
    urgent: 'Call in the morning if guests are coming or you are moving in.',
  },
  pest: {
    ...AT_HOME,
    eyebrow: 'Certified Pest Control at Home',
    who: 'a certified pest control expert',
    team: { title: 'Certified', subtitle: 'Experts' },
    brings: 'who checks the rooms before any treatment',
    short: 'A certified expert inspects your home, confirms the price first and treats the places where pests live.',
    problemsHeading: (item: string) => `Common ${item} problems and signs`,
    problemHeadings: (item: string) => [`Signs of a ${item} problem`, `What people notice first`, `Common ${item} problems we treat`],
    details: 'where you have seen them, the size of the home and since when',
    check: 'inspects the home and confirms the price',
    finish: 'The treatment is done, and you are told what to do for the next few days.',
    done: 'the treatment is done',
    urgent: 'Call in the morning if someone at home has an allergy or there is a small baby.',
  },
  business: {
    eyebrow: 'Trained Crew, After-hours Slots',
    who: 'a trained crew',
    team: { title: 'Trained', subtitle: 'Crew' },
    brings: 'with the machines and products needed',
    short: 'A trained crew confirms the price first, then cleans before you open or after you close.',
    problemsHeading: (item: string) => `What we clean in your ${item}`,
    problemHeadings: (item: string) => ['What we clean and how', `Where a busy ${item} needs the most care`, `Common ${item} cleaning needs`],
    details: 'the area, what needs cleaning and a few photos if you have them',
    check: 'looks at the site and confirms the price',
    finish: 'The cleaning is done in the hours you choose, and you check the result before paying.',
    done: 'the cleaning is done',
    urgent: 'Tell us your opening time and we plan the crew around it.',
    spot: 'workplace',
    slots: '',
    fast: { title: 'After-hours', subtitle: 'Slots' },
    soon: (repair: string, place: string) => `How soon can I book ${repair} in ${place}?`,
    workHeading: 'Work done at your premises',
    reach: {
      tower: 'It depends on the size of the crew you need, so call a few days ahead if you can. Please share the building name, floor and unit number, and arrange entry for the crew.',
      house: 'It depends on the size of the crew you need, so call a few days ahead if you can. Please share the shop or plot number and a landmark.',
      city: (city: string) => `It depends on the area to be cleaned and which crews are free in ${city}, so call a few days ahead if you can. Early-morning, late-evening and Sunday slots can be booked.`,
    },
    sameDay: (place: string, urgent: string) => [
      `Usually within a few days. A small site near ${place} is easier to fit in than a large one, so tell us the area when you call.`,
      'Call us with the size and the hours you can give us, and we offer the first slot when a full crew is free.',
      `It depends on the crew size. ${urgent}`,
    ],
  },
  villa: {
    eyebrow: 'Bigger Crew for Large Homes',
    who: 'a trained crew',
    team: { title: 'Crew of', subtitle: '4–8 People' },
    brings: 'with machines, ladders and marble-safe products',
    short: 'A crew of 4–8 confirms the price first, then cleans every floor, staircase and terrace.',
    problemsHeading: (item: string) => `What we clean in your ${item}`,
    problemHeadings: (item: string) => ['What we clean and how', `Where a ${item} needs the most care`, `Common ${item} cleaning needs`],
    details: 'the number of floors and rooms, the condition and a few photos if you have them',
    check: 'looks at the villa and confirms the price',
    finish: 'The crew cleans floor by floor, and you check every room before paying.',
    done: 'the cleaning is done',
    urgent: 'Call early if guests are coming or you are moving in on a fixed date.',
    spot: 'villa',
    slots: '',
    fast: { title: 'Marble', subtitle: 'Care' },
    soon: (repair: string, place: string) => `How soon can I book ${repair} in ${place}?`,
    workHeading: 'Work done at your villa',
    reach: {
      tower: 'It depends on when a full crew is free, so call a few days ahead if you can. Please share the villa or plot number, and register the crew at the gate.',
      house: 'It depends on when a full crew is free, so call a few days ahead if you can. Please share the house number, a landmark and where a vehicle can stop.',
      city: (city: string) => `It depends on when a full crew is free in ${city}, so call a few days ahead if you can. Share the number of floors and rooms to save time.`,
    },
    sameDay: (place: string, urgent: string) => [
      `Usually within a few days. A villa needs a crew of 4–8, so an early call from ${place} gives you more dates to choose from.`,
      'Give us two dates that suit you, and we confirm the one when a full crew is free.',
      `It depends on the size of the villa. ${urgent}`,
    ],
  },
};

function homeWording(copy: HomeServiceCopy, short: string): Wording {
  const words = HOME_WORDS[copy.kind];
  const spot = copy.spot ?? words.spot;
  const { price, promise } = copy;
  const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
  const isVisit = price.subtitle === 'Visit Charge';
  return {
    eyebrow: words.eyebrow,
    places: copy.places ?? 'homes',
    soon: words.soon(copy.repair, short),
    lead: (place) => `Looking for ${copy.repair} in ${place}? CityCalls sends ${words.who} to your ${spot}, ${words.brings}. ${copy.about}`,
    intros: (area) => [
      `Looking for ${copy.repair} in ${area}? CityCalls sends ${words.who} to your ${spot}, ${words.brings}. ${copy.about}`,
      `${copy.about} In ${area}, ${words.who} from CityCalls does this at your ${spot}.`,
      `CityCalls offers ${copy.repair} in ${area}, at a price you approve first. ${copy.about}`,
      `Planning ${copy.repair} in ${area}? Tell us about your ${spot} and ${words.who} comes to you. ${copy.about}`,
    ],
    shortDescription: (place) => `Book ${copy.repair} in ${place}. ${words.short}`,
    descriptions: (place) => {
      const lead = `Need ${copy.repair} in ${place}?`;
      return [
        `${lead} ${capital(words.who.replace(/^a /, ''))} at your ${spot}. ${capital(`${words.slots}${price.short}`)}, ${promise.short}. Call ${PHONE}.`,
        `${lead} ${capital(`${words.slots}${price.short}`)}, ${promise.short}. Call ${PHONE}.`,
        `${lead} ${capital(price.short)}, ${promise.short}. Call ${PHONE}.`,
        `${lead} ${capital(price.short)}. Call ${PHONE}.`,
      ];
    },
    features: [words.team, words.fast, { title: price.title, subtitle: price.subtitle }, { title: promise.title, subtitle: promise.subtitle }],
    reach: words.reach,
    problem: (problem, detail) => `<strong>${problem}:</strong> ${detail}.`,
    standard: {
      problemsHeading: words.problemsHeading(copy.item),
      cost: [`How much does ${copy.repair} cost in ${short}?`, `${price.text} The final price depends on ${price.depends}. The expert confirms it with you before starting.`],
      charges: `${price.text} What you pay in the end depends on ${price.depends}. The expert ${words.check} first, and starts only after you agree. You can pay by UPI, card, wallet or cash once ${words.done}.`,
      steps: [`Book online, call ${PHONE} or message us on WhatsApp.`, `Tell us ${words.details}, and choose a time that suits you.`, `The expert visits, ${words.check}.`, words.finish],
      promise: [promise.questions[0], promise.answer],
    },
    local: {
      visitHeadings: [`Before we visit you in ${short}`, `Planning a visit in ${short}`, `Good to know when booking from ${short}`],
      problemHeadings: words.problemHeadings(copy.item),
      workHeadings: ['What we do on the visit', 'What the service includes', words.workHeading],
      charges: [
        `${price.text} The final price depends on ${price.depends}, and it is confirmed before we start.`,
        isVisit
          ? `You first pay ${price.title} for the visit. The rest depends on ${price.depends}, and you hear that figure before any work begins.`
          : `${price.text} The expert sees the work first, because the bill depends on ${price.depends}.`,
        `No two ${copy.places ?? 'homes'} cost the same, as the price depends on ${price.depends}. ${price.text}`,
        `${price.text} The expert ${words.check}, and work starts only if you say yes. The bill depends on ${price.depends}.`,
      ],
      bookings: [
        `Book online, call ${PHONE} or send a WhatsApp message with ${words.details}. Pay by UPI, card, wallet or cash after ${words.done}.`,
        `To book, call or WhatsApp ${PHONE}, or use the form on this page. You can pay by cash, UPI, card or wallet once ${words.done}.`,
        `Share your address and a time that suits you on ${PHONE} or through the booking form. Payment is taken at the end, by UPI, card, wallet or cash.`,
      ],
      promises: promise.questions.map((question): Question => [question, promise.answer]),
      sameDay: words.sameDay(short, words.urgent),
    },
  };
}

export const isHomeService = (copy: ServiceCopy): copy is HomeServiceCopy => 'kind' in copy;

// short: the area, or the city itself on a city's page.
export const wordingFor = (copy: ServiceCopy, short: string): Wording => (isHomeService(copy) ? homeWording(copy, short) : repairWording(copy, short));
