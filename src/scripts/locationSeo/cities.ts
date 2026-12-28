import type { City } from './buildPage';

// Cities with their own text (`match`: the ways they are spelt in admin), for
// "npm run seed:location-pages" and "Create missing pages" in Admin → City
// Cards. Any other city gets a general text.
export const CITIES: (City & { match: RegExp })[] = [
  {
    name: 'Ghaziabad',
    match: /^\s*gh?aziabad\s*$/i,
    intro: 'From the high-rises of Indirapuram and Raj Nagar Extension to the independent homes of Kavi Nagar, our technicians come to you.',
    areas: ['Indirapuram', 'Vaishali', 'Vasundhara', 'Kaushambi', 'Raj Nagar', 'Raj Nagar Extension', 'Crossing Republik', 'Kavi Nagar', 'Sahibabad'],
  },
  {
    name: 'Noida',
    match: /^\s*noida\s*$/i,
    intro: 'Whether you live in a society along the Noida Expressway or a builder floor in the older sectors, our technicians come to you.',
    areas: ['Sector 10', 'Sector 18', 'Sector 50', 'Sector 62', 'Sector 75', 'Sector 76', 'Sector 78', 'Sector 137', 'the Noida Expressway'],
  },
  {
    name: 'Delhi NCR',
    match: /^\s*delh(i(\s+ncr)?)?\s*$/i,
    intro: 'Homes across the capital region rely on their appliances every day, so our technicians travel to you wherever you are in the NCR.',
    homeIntro: 'From DDA flats and builder floors to large houses and high-rise societies, our experts travel to you wherever you are in the NCR.',
    areas: ['Delhi', 'Noida', 'Ghaziabad', 'Gurugram', 'Faridabad'],
  },
  {
    name: 'Gurugram',
    match: /^\s*(gurugram|gurgaon)\s*$/i,
    alsoCalled: 'Gurgaon',
    intro: 'From the apartment towers of Golf Course Road and Sohna Road to the floors and houses of DLF and Palam Vihar, our technicians come to you anywhere in Gurugram (Gurgaon).',
    areas: ['DLF Phase 1 to 5', 'Sushant Lok', 'Golf Course Road', 'Sohna Road', 'Palam Vihar', 'South City', 'Sector 14', 'Sector 56', 'Sector 57'],
  },
  {
    name: 'Faridabad',
    match: /^\s*faridabad\s*$/i,
    intro: 'Whether you live in an independent house in NIT or the older sectors, or in a new society in Greater Faridabad, our technicians come to you.',
    areas: ['NIT Faridabad', 'Sector 15', 'Sector 16', 'Sector 21', 'Sector 28', 'Green Field Colony', 'Greater Faridabad', 'Ballabhgarh'],
  },
];

// Any city: its own text, or a general one.
export const cityText = (name: string): City =>
  CITIES.find((city) => city.name.toLowerCase() === name.trim().toLowerCase()) ?? { name, intro: '', areas: [] };

// One name for a city, however it is spelt in admin ("Gaziabad", "Delhi").
export const cityName = (text: string) => CITIES.find((city) => city.match.test(text))?.name ?? text.trim();

// Misspelt cities put right in a page's text, but not in web addresses.
const TYPOS: [RegExp, string][] = [
  [/(?<![-/\w])gaziabad\b(?!-)/gi, 'Ghaziabad'],
  [/(?<![-/\w])delh\b(?!-)/gi, 'Delhi'],
];
export const correctCityTypos = (text: string) =>
  TYPOS.reduce((fixed, [typo, city]) => fixed.replace(typo, (word) => (word === word.toLowerCase() ? city.toLowerCase() : city)), text);
