// Festival calendar for the automatic festival pushes (festivalAutopilot.ts)
// and the admin's festival list. Built in, so nothing has to be seeded:
// - Fixed-date festivals repeat every year (same windows as the customer
//   app's built-in festival looks, store_theme.dart _yearly).
// - Lunar festivals move every year, so they carry dated entries. Add the
//   next year's dates here, or schedule the festival in Admin → Customer App
//   → App Themes (a scheduled theme's window always wins).

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;

/** India date (YYYY-MM-DD) of a moment. */
export function indiaDate(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}
/** The moment of HH:mm India time on an India date. */
export function indiaDateTime(date: string, time: string): Date {
  return new Date(`${date}T${time}:00+05:30`);
}

export interface FestivalDef {
  key: string;
  name: string;
  emoji: string;
  /** Main-day title, e.g. "Merry Christmas!" */
  greet: string;
  /** Body for the days before. */
  prep: string;
  /** Body on the main day. */
  day: string;
  /** Title and body for the days after. */
  after?: { title: string; body: string };
}

export const FESTIVALS: Record<string, FestivalDef> = {
  christmas: {
    key: 'christmas', name: 'Christmas', emoji: '🎄', greet: 'Merry Christmas!',
    prep: 'Get your home party-ready: deep cleaning, AC and geyser checks, and a quick fix for anything acting up.',
    day: 'Season’s greetings from all of us at CityCalls. Need a hand today? Our experts are a tap away.',
    after: { title: 'New Year guests coming? 🎉', body: 'Book a deep clean or a quick repair now and welcome the New Year in a home that just works.' },
  },
  newyear: {
    key: 'newyear', name: 'New Year', emoji: '🎉', greet: 'Happy New Year!',
    prep: 'Start the year fresh: home deep cleaning, appliance service and repairs by verified experts.',
    day: 'Wishing you a year of comfort at home. CityCalls is here whenever you need a hand.',
    after: { title: 'Fresh year, fresh home ✨', body: 'Fix what you put off last year. Book a verified CityCalls expert in a tap.' },
  },
  sankranti: {
    key: 'sankranti', name: 'Lohri & Makar Sankranti', emoji: '🪁', greet: 'Happy Lohri & Makar Sankranti!',
    prep: 'Cold mornings? Get your geyser, heater and RO checked before the festivities.',
    day: 'Wishing you warmth, sweets and sunny skies. CityCalls experts are here when you need them.',
    after: { title: 'Winter-ready home? ❄️', body: 'Geyser, heater or RO acting up? Book a quick check with CityCalls.' },
  },
  republicday: {
    key: 'republicday', name: 'Republic Day', emoji: '🇮🇳', greet: 'Happy Republic Day!',
    prep: 'Long weekend ahead? Get your home sorted first: cleaning, repairs and appliance service.',
    day: 'Proud to serve homes across India. Book trusted, verified experts on CityCalls.',
    after: { title: 'Long weekend, short to-do list 🏡', body: 'Let CityCalls experts handle the repairs while you relax.' },
  },
  womensday: {
    key: 'womensday', name: 'Women’s Day', emoji: '💐', greet: 'Happy Women’s Day!',
    prep: 'Plan a little me-time: salon and spa at home with HiGlow.',
    day: 'Take a moment for yourself today: salon and spa at home with HiGlow, booked in a tap.',
  },
  holi: {
    key: 'holi', name: 'Holi', emoji: '🎨', greet: 'Happy Holi!',
    prep: 'Before the colours fly: book a home deep clean, sofa cleaning or AC service now.',
    day: 'Wishing you a colourful, joyful Holi from CityCalls! Stay safe and have fun.',
    after: { title: 'Colours everywhere? 🧽', body: 'Book a post-Holi deep clean or sofa and carpet cleaning. We’ll handle the mess.' },
  },
  eid: {
    key: 'eid', name: 'Eid', emoji: '🌙', greet: 'Eid Mubarak!',
    prep: 'Guests on the way? Get your home Eid-ready with cleaning and repairs by verified experts.',
    day: 'Wishing you and your family a blessed Eid. CityCalls is here whenever you need a hand.',
    after: { title: 'Hosting this week? 🏡', body: 'Quick cleaning or a repair before guests arrive? Book a CityCalls expert in a tap.' },
  },
  bakrid: {
    key: 'bakrid', name: 'Eid al-Adha', emoji: '🌙', greet: 'Eid al-Adha Mubarak!',
    prep: 'Get your home ready for the festival with cleaning and quick repairs.',
    day: 'Wishing you peace, joy and togetherness this Eid al-Adha.',
  },
  independenceday: {
    key: 'independenceday', name: 'Independence Day', emoji: '🇮🇳', greet: 'Happy Independence Day!',
    prep: 'Long weekend coming up? Get your AC and appliances checked before the holiday.',
    day: 'Freedom from home worries: AC, appliance and home services by verified experts.',
    after: { title: 'Holiday over, home to-do list on? 🏡', body: 'Book cleaning, repairs or AC service with CityCalls in a tap.' },
  },
  rakhi: {
    key: 'rakhi', name: 'Raksha Bandhan', emoji: '🎁', greet: 'Happy Raksha Bandhan!',
    prep: 'Family coming over? Get your home festival-ready with cleaning and quick repairs.',
    day: 'Celebrate the bond today. CityCalls experts are a tap away if anything needs fixing.',
  },
  janmashtami: {
    key: 'janmashtami', name: 'Janmashtami', emoji: '🦚', greet: 'Happy Janmashtami!',
    prep: 'Get your home ready for the celebrations: cleaning, lights and electrical checks.',
    day: 'Wishing you a joyful Janmashtami from the CityCalls family.',
  },
  ganesh: {
    key: 'ganesh', name: 'Ganesh Chaturthi', emoji: '🙏', greet: 'Ganpati Bappa Morya!',
    prep: 'Welcome Bappa to a sparkling home: deep cleaning, electrical and lighting checks.',
    day: 'Happy Ganesh Chaturthi! Wishing you wisdom, joy and new beginnings.',
  },
  onam: {
    key: 'onam', name: 'Onam', emoji: '🌼', greet: 'Happy Onam!',
    prep: 'Get your home ready for the Onam feast: cleaning, kitchen appliance and RO service.',
    day: 'Wishing you a prosperous and happy Onam from CityCalls.',
  },
  navratri: {
    key: 'navratri', name: 'Navratri', emoji: '🪔', greet: 'Happy Navratri!',
    prep: 'Nine nights of celebration ahead: get your home cleaned and your lights and wiring checked.',
    day: 'Wishing you nine nights of joy and devotion from CityCalls.',
  },
  dussehra: {
    key: 'dussehra', name: 'Dussehra', emoji: '🏹', greet: 'Happy Dussehra!',
    prep: 'Get your home ready for Dussehra: cleaning, repairs and appliance service by verified experts.',
    day: 'May good always win. Happy Dussehra from the CityCalls family.',
  },
  diwali: {
    key: 'diwali', name: 'Diwali', emoji: '🪔', greet: 'Happy Diwali!',
    prep: 'Diwali cleaning, lights and wiring checks, appliance service: book it all with verified experts.',
    day: 'Wishing you a bright and safe Diwali. Thank you for letting CityCalls into your home this year.',
    after: { title: 'Post-Diwali cleanup? ✨', body: 'Book a deep clean or sofa cleaning and get your home back in shape.' },
  },
  gurpurab: {
    key: 'gurpurab', name: 'Guru Nanak Jayanti', emoji: '🙏', greet: 'Happy Gurpurab!',
    prep: 'Get your home ready for Gurpurab with cleaning and quick repairs.',
    day: 'Wishing you peace and blessings on Guru Nanak Jayanti.',
  },
  gandhijayanti: {
    key: 'gandhijayanti', name: 'Gandhi Jayanti', emoji: '🕊️', greet: 'Gandhi Jayanti greetings',
    prep: 'Simple living, honest work: that is how CityCalls experts serve your home.',
    day: 'Simple living, honest work: that is how CityCalls experts serve your home.',
  },
};

// Every year: [key, start MM-DD, main MM-DD, end MM-DD]. A window may run
// into the next year (New Year).
const YEARLY: [string, string, string, string][] = [
  ['christmas', '12-18', '12-25', '12-26'],
  ['newyear', '12-29', '01-01', '01-02'],
  ['sankranti', '01-11', '01-14', '01-15'],
  ['republicday', '01-23', '01-26', '01-27'],
  ['womensday', '03-08', '03-08', '03-08'],
  ['independenceday', '08-12', '08-15', '08-16'],
  ['gandhijayanti', '10-02', '10-02', '10-02'],
];

// Lunar festivals: [key, start, main, end] (India dates). 2027 dates from the
// central holiday list / panchang; Eid dates depend on the moon and may move a day.
const DATED: [string, string, string, string][] = [
  ['eid', '2027-03-08', '2027-03-10', '2027-03-11'],
  ['holi', '2027-03-19', '2027-03-22', '2027-03-23'],
  ['bakrid', '2027-05-16', '2027-05-17', '2027-05-17'],
  ['rakhi', '2027-08-14', '2027-08-17', '2027-08-17'],
  ['janmashtami', '2027-08-23', '2027-08-25', '2027-08-25'],
  ['ganesh', '2027-09-01', '2027-09-04', '2027-09-04'],
  ['onam', '2027-09-10', '2027-09-12', '2027-09-12'],
  ['navratri', '2027-09-28', '2027-09-30', '2027-09-30'],
  ['dussehra', '2027-10-07', '2027-10-09', '2027-10-09'],
  ['diwali', '2027-10-25', '2027-10-29', '2027-10-31'],
  ['gurpurab', '2027-11-12', '2027-11-14', '2027-11-14'],
];

export interface FestivalOccurrence {
  /** Stable id, e.g. "christmas-2026". */
  id: string;
  key: string;
  name: string;
  emoji: string;
  start: string;
  end: string;
  /** The day itself (greeting to both apps); unset for a theme with no known day. */
  mainDay?: string;
  source: 'CALENDAR' | 'THEME';
  /** The App Themes entry that set the window, when one did. */
  themeName?: string;
}

export interface FestivalTheme {
  key: string;
  name: string;
  base?: string;
  eyebrow?: string;
  startsAt?: Date;
  endsAt?: Date;
}

const GENERIC: Omit<FestivalDef, 'key' | 'name'> = {
  emoji: '✨', greet: 'Festive wishes from CityCalls!',
  prep: 'Get your home festival-ready: cleaning, repairs and appliance service by verified experts.',
  day: 'Wishing you joy and light. CityCalls experts are a tap away whenever you need them.',
};

export function festivalDef(occ: Pick<FestivalOccurrence, 'key' | 'name'>): FestivalDef {
  return FESTIVALS[occ.key] ?? { key: occ.key, name: occ.name, ...GENERIC };
}

function builtInBetween(from: string, to: string): FestivalOccurrence[] {
  const out: FestivalOccurrence[] = [];
  const firstYear = Number(from.slice(0, 4)) - 1;
  const lastYear = Number(to.slice(0, 4)) + 1;
  for (let year = firstYear; year <= lastYear; year++) {
    for (const [key, s, m, e] of YEARLY) {
      const start = `${year}-${s}`;
      const wraps = e < s;
      const end = `${wraps ? year + 1 : year}-${e}`;
      const mainDay = `${m < s ? year + 1 : year}-${m}`;
      const def = FESTIVALS[key];
      out.push({ id: `${key}-${mainDay.slice(0, 4)}`, key, name: def.name, emoji: def.emoji, start, end, mainDay, source: 'CALENDAR' });
    }
  }
  for (const [key, start, mainDay, end] of DATED) {
    const def = FESTIVALS[key];
    out.push({ id: `${key}-${mainDay.slice(0, 4)}`, key, name: def.name, emoji: def.emoji, start, end, mainDay, source: 'CALENDAR' });
  }
  return out.filter((o) => o.end >= from && o.start <= to);
}

/**
 * Festivals whose window touches [from, to]: the built-in calendar, with
 * windows from App Themes taking over (matched by the theme's look, e.g. a
 * "Christmas 2026" theme on the christmas look). One entry per festival, so
 * a theme and the calendar never show the same festival twice.
 */
export function festivalsBetween(from: string, to: string, themes: FestivalTheme[] = []): FestivalOccurrence[] {
  const list = builtInBetween(addDays(from, -45), addDays(to, 45));
  for (const t of themes) {
    if (!t.startsAt) continue;
    const start = indiaDate(t.startsAt);
    const end = indiaDate(t.endsAt ?? t.startsAt);
    if (end < start) continue;
    // The app theme and the calendar have different names for the same day.
    const look = t.base === 'gurunanak' ? 'gurpurab' : t.base;
    const base = (look && FESTIVALS[look] ? look : Object.keys(FESTIVALS).find((k) => t.key.startsWith(k))) ?? undefined;
    // The calendar entry for the same festival near this window.
    const match = base
      ? list.find((o) => o.key === base && daysBetween(end, o.start) <= 10 && daysBetween(o.end, start) <= 10)
      : undefined;
    if (match) {
      match.start = start;
      match.end = end;
      if (match.mainDay && (match.mainDay < start || match.mainDay > end)) match.mainDay = undefined;
      match.source = 'THEME';
      match.themeName = t.name;
    } else {
      const def = base ? FESTIVALS[base] : undefined;
      list.push({
        id: `theme-${t.key}`, key: base ?? t.key, name: def?.name ?? t.name, emoji: def?.emoji ?? '✨',
        start, end, source: 'THEME', themeName: t.name,
      });
    }
  }
  return list.filter((o) => o.end >= from && o.start <= to).sort((a, b) => a.start.localeCompare(b.start));
}

/** Which festival speaks on a day when two overlap: the day itself first, then the nearest one ahead. */
export function festivalForDay(date: string, list: FestivalOccurrence[]): FestivalOccurrence | undefined {
  const score = (o: FestivalOccurrence) => {
    if (!o.mainDay) return 100;
    const d = daysBetween(date, o.mainDay);
    return d >= 0 ? d : -d + 0.5;
  };
  return list.filter((o) => o.start <= date && date <= o.end).sort((a, b) => score(a) - score(b))[0];
}

export interface FestivalDayMessages {
  phase: 'BEFORE' | 'DAY' | 'AFTER';
  customer: { title: string; body: string };
  /** The field and vendor app's greeting, on the main day only. */
  field?: { title: string; body: string };
}

/** The customer message (and field greeting) for one day of a festival. */
export function festivalMessages(occ: FestivalOccurrence, date: string): FestivalDayMessages {
  const def = festivalDef(occ);
  const name = def.name;
  const e = def.emoji;
  const dayIndex = daysBetween(occ.start, date);

  if (occ.mainDay && date === occ.mainDay) {
    return {
      phase: 'DAY',
      customer: { title: `${def.greet} ${e}`, body: def.day },
      field: {
        title: `${def.greet} ${e}`,
        body: `Thank you for keeping homes running. Wishing you and your family a wonderful ${name}. Stay safe on every job today.`,
      },
    };
  }

  if (occ.mainDay && date > occ.mainDay) {
    const after = def.after ?? { title: `Hope you had a wonderful ${name} ${e}`, body: 'Time to put the home back in order? Book cleaning or repairs with CityCalls.' };
    return { phase: 'AFTER', customer: after };
  }

  const left = occ.mainDay ? daysBetween(date, occ.mainDay) : undefined;
  if (left === 1) {
    return { phase: 'BEFORE', customer: { title: `${name} is tomorrow! ${e}`, body: `Book today to get your home ready in time. ${def.prep}` } };
  }
  // The last few days count down.
  if (left !== undefined && left <= 3) {
    return {
      phase: 'BEFORE',
      customer: {
        title: `${name} is ${left} days away ${e}`,
        body: left === 3 ? def.prep : 'Book early and get the slot you want. Verified CityCalls experts, upfront prices.',
      },
    };
  }
  // A theme with no known main day: its last day says so.
  if (!occ.mainDay && date === occ.end && occ.end !== occ.start) {
    return { phase: 'BEFORE', customer: { title: `Last day of ${name} ${e}`, body: def.prep } };
  }
  // Earlier days take turns.
  const options = [
    { title: `${name} is coming ${e}`, body: def.prep },
    { title: `Get ready for ${name} ${e}`, body: 'Book early and get the slot you want. Verified CityCalls experts, upfront prices.' },
    { title: `${name} prep, sorted ✅`, body: 'From deep cleaning to AC and appliance fixes, book it all in one app. Pay after the job is done.' },
  ];
  return { phase: 'BEFORE', customer: options[dayIndex % options.length] };
}
