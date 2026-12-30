import type { Area } from './areas';
import type { HomeServiceCopy } from './homeServices';
import type { HomeType } from './services';

// Visit advice for Home Cleaning and Pest Control pages. An area's own advice
// (`visit`) is used when it also makes sense there; when it is about an
// appliance, its line here, else one of the general ones below.
const APPLIANCE = /applian|repair|fault|fridge|\bACs?\b|washing|geyser|\bunits?\b|\bmodel\b|sticker|brand|voltage|borewell|earthing|wiring|plug point|\bpower\b|water (has|shut|or)|heavy part|part out|part may|carried|tools|multi-split|copper|filters|gas work|something heavy|over ten years|cabinet around|two or three/i;

// Not advice for an office or a restaurant, or for a villa.
const HOME_ONLY = /home|hous(e|ing)|flat|tower|societ|famil|floor|room|rent|landlord|tenant|\bPGs?\b|guest|stud|child|pets|balcon|terrace|kitchen|resident|reception|neighbour|moved? in|moving|allotted|handover|gate|guard|visitor|entry|lift|stairs|colony|driveway|elder|parents|bungalow|pest|insect|festival|kids|baby|maintenance/i;
const FLAT_ONLY = /flat|tower|societ|lift|apartment|rent|landlord|tenant|\bPGs?\b|studio|walk-up|stairs|neighbour|allotted|pest|insect|maintenance|which floor|your floor|floor you|floor number|the floor|and floor/i;

const AREA_VISITS: Record<string, Record<string, string>> = {
  Ghaziabad: {
    'Wave City': 'Wave City is spread out and some sectors are still being built up, so please send a map pin with the sector, block and plot number.',
    'Lohia Nagar': 'Many homes here have been extended over the years. Tell us how many floors and rooms are included, so enough time is kept for the visit.',
    Mahagunpuram: 'Give us your tower and flat number and approve the visitor entry before the slot. Tell the guard if equipment is being brought in.',
    'Pandav Nagar': 'The lanes are narrow, so a landmark or a map pin saves time. Tell us where a two-wheeler with equipment can stop.',
    'Siddharth Vihar': 'Many families here have moved in only recently. Share your society, tower and flat number and approve the entry on the gate app.',
    Sahibabad: 'Sahibabad covers both homes and industrial plots, so tell us the colony name and not just "Sahibabad". Mention it if the work is in a shop or factory.',
    'Kavi Nagar': 'Houses are arranged by block, so the block letter matters as much as the house number. For an independent house, tell us how many floors need the service.',
    'Nehru Nagar': 'Please say whether you are in Nehru Nagar I, II or III. The three are close together but have similar house numbers.',
    'Shalimar Garden': 'Mention Main, Extension 1 or Extension 2 with your plot number. Most buildings are builder floors with stairs only, so tell us your floor.',
    'Pratap Vihar': 'Tell us the sector and whether you are in a housing-board flat or a house. The size of the home decides how long the visit takes.',
  },
  Noida: {
    'Sector 52': 'In a rented floor, check with your landlord who pays before the visit. It avoids a delay once the price is confirmed.',
    'Sector 77': 'If you are out at work, a family member can show the expert around. Keep your phone close, as the work starts only after you approve the price.',
    'Sector 78': 'Some societies allow outside workers only between fixed hours. Ask your maintenance office and pick a slot that fits.',
    'Sector 143': 'If you have just moved in, book before all the furniture arrives. An empty room is quicker to work in.',
    'Sector 27': 'Older houses here often have a store room or a rear courtyard. Mention these when you book, so they are not left out.',
    'Sector 34': 'Several apartment blocks here are older and have no lift. Tell us your floor, as the equipment has to come up the stairs.',
    'Sector 46': 'Children and pets are best kept in another room during the visit. Clear a little space so the expert can start at once.',
    'Sector 150': 'It is a longer drive from central Noida, so describe the work in detail when you book. A few photos help the expert come prepared.',
    'Techzone 4': 'Many flats are newly occupied and still have interior work going on. Fine dust from it settles everywhere, so mention any recent renovation.',
    'Beta 1': 'Many homes here have been lived in for years. Tell us when this work was last done, as it helps plan the time needed.',
    'Beta 2': 'If several people share the flat, choose one person to approve the price. Work starts only after that approval.',
  },
  'Delhi NCR': {
    'Dwarka Sector 2': 'Most blocks are walk-up flats. Tell us your floor, as the equipment has to come up the stairs.',
    'Dwarka Sector 18': 'Lifts in some societies are reserved for goods at set times. Check this before you choose a slot.',
    'IP Extension': 'Society flats here are often twenty years old or more. Mention any damp walls or old woodwork when you book.',
    'Mayur Vihar Phase 3': 'In smaller flats, clear a little floor space before the visit. It lets the expert start without moving furniture.',
    'Laxmi Nagar': 'If you live in a rented room, get your landlord’s approval before the visit. For a PG, share the number of rooms.',
    'Surajmal Vihar': 'Many homes here have a garden or more than one kitchen. Tell us exactly which parts need attention.',
    'Greater Kailash 2': 'Buildings here usually have stilt parking and a guard. Leave the visit time with the guard so the gate is opened.',
    'Chittaranjan Park': 'During Durga Puja many roads are closed to vehicles. Book before the festival week, when slots also fill up quickly.',
    'Malviya Nagar': 'Rented floors are common here. If you are moving in or out, tell us the date, so the work is finished in time.',
    'Rohini Sector 16': 'Homes on small plots often go up several floors. Tell us which floors are included when you book.',
    'Rohini Sector 19': 'Ask the society office if outside workers are allowed on Sundays before you choose a weekend slot.',
    'Model Town': 'Larger homes may need more than one visit or a bigger team. Tell us the number of rooms and floors.',
    'Civil Lines': 'Old bungalows have high ceilings, thick walls and old woodwork. Mention these, so the right equipment is brought.',
    'Kirti Nagar': 'Sawdust from the furniture market settles quickly in nearby homes. Say so if yours is close to it.',
    Daryaganj: 'Old buildings can have steep, narrow stairs. Let us know your floor, as the equipment is brought up by hand.',
  },
  Gurugram: {
    'Sector 4': 'Many houses here have been extended floor by floor. Tell us which floors are included and who lives on each.',
    'Sector 5': 'Roads around the temple are packed during Navratri and on fair days. Pick another day if the work can wait.',
    'Sector 46': 'If you rent a floor here, ask your landlord first. It saves a second visit.',
    'DLF Phase 3': 'Paying-guest homes and studios are common. Tell us the number of rooms, and get the owner’s approval first.',
    'Sector 15 Part 1': 'Part 1 and Part 2 lie on different sides of the main road. Write the part number in your address.',
    'Sushant Lok Phase 3': 'Construction is still common on empty plots, and it brings in dust and pests. Mention any work next door.',
    'Sector 55': 'Older societies here may have small service lifts. Tell us the floor, as the equipment is brought up with the expert.',
    'Vatika City': 'Tell the facility desk about the visit in advance, so the team and its equipment are let in without a wait.',
    'Uppal Southend': 'Many homes here use the terrace every day. Tell us if it is included, and make sure its door can be opened.',
    'Sector 62': 'Large flats here can have four or more bedrooms. Tell us the number of rooms so enough time is kept.',
    'Sector 66': 'If your society has its own housekeeping or pest control plan, check what it covers inside the flat before you book.',
    'Tulip Violet': 'Balconies here are often used for storage. Keep the area clear before the visit.',
    'Tulip White': 'Ask your maintenance office if outside teams need a gate pass. Arrange it before the slot.',
    'Sector 90': 'Homes here are some distance from the main city. List everything you need in one go when you book.',
    'Sector 92': 'Families are still moving into many towers here. If the flat has been empty for months, tell us when you book.',
    'Sector 104': 'Flats here are often large. Tell us how many bedrooms and bathrooms need the service.',
    'Sector 109': 'Older towers on the expressway may have damp spots near the shafts. Mention them if you have noticed any.',
  },
  Faridabad: {
    'Sector 7': 'The sector is split into 7A to 7F and similar parts. The letter decides which street the expert looks for.',
    'Sector 11': 'Large homes here can have several bathrooms and more than one kitchen. Count them when you book.',
    'Sector 14': 'If staff will receive the expert, tell them which rooms are included and who approves the price.',
    'Sector 21D': 'Homes near the hill side get a lot of dust, and insects from the open land. Tell us which rooms face that side.',
    'Puri Pranayam': 'The facility team may need a day’s notice for outside work. Ask before you fix the slot.',
    'NIT 2': 'Homes are narrow and tall here. Tell us the number of floors, as each one adds to the time.',
    'NIT 4': 'Older homes here often have damp corners and wooden frames. Point them out at the start of the visit.',
    'Sector 46': 'Terraces are used a lot here. Keep the terrace key ready if you want that area included.',
    'Sector 50': 'Homes here use both ground and municipal supply, and hard water leaves marks. Tell us where you see them.',
    'Sector 55': 'Small plots often have a wash area on the roof. Tell us if it is part of the work.',
    'Sector 56': 'Some houses here are newly built. Mention any cement or paint marks left from the construction.',
    'Spring Field Colony': 'The colony has both old houses and new builder floors. Tell us which one yours is, and the floor.',
    'BPTP Princess Park': 'Residents often plan visits together with a neighbour. Give us both flat numbers in one call if you do.',
    'BPTP Elite Floors': 'There is no reception at these floors. Be reachable by phone, as the expert comes directly to your door.',
    'Omaxe Heights': 'Many flats here have been lived in for over a decade. Tell us when this work was last done.',
    'Omaxe World Street': 'Shops are named by themed streets. Tell us the street name and shop number, and your closing time.',
    'SRS Residency': 'Flats here are compact. Clear the floor and shelves before the visit, so the work moves faster.',
    'Puri Amanvilas': 'Most floors here are new. Tell us if the interiors are finished or work is still going on.',
    'RPS Palms': 'Floors share a common entrance. Let your neighbours know the time, so the gate is not locked.',
    'Adore Happy Homes': 'Flats and balconies are small, so the work is quick. Move clothes stands and pots inside before the visit.',
    'Amolik Heights': 'If your flat was allotted recently, book before you move in. Empty rooms are easier to work in.',
  },
};

const GENERAL: Record<HomeServiceCopy['kind'], Record<HomeType, string[]>> = {
  cleaning: {
    tower: [
      'Share your society, tower and flat number, and approve the visitor entry before the slot starts.',
      'Tell us your floor and whether the service lift is free, as the machines come up with the cleaner.',
      'Keep one power socket and a tap free, and move breakable items to a shelf before we start.',
      'If only a tenant or a helper will be at home, share the number of the person who approves the price.',
      'Send two or three photos when you book. They show the condition better than a description.',
      'Many societies stop noisy work in the afternoon. Check the timings if a scrubbing machine will be used.',
      'Put away cash, jewellery and papers before the visit, so nothing has to be moved by the cleaner.',
    ],
    house: [
      'Share your house number, floor and a landmark, as numbering can jump from one lane to the next.',
      'If the lane is narrow or gated, let us know where a vehicle with machines can stop.',
      'Make sure there is water in the tank before the slot, as most cleaning needs a steady supply.',
      'Tell us which floors and rooms are included, so the right amount of time is kept.',
      'If the floor is rented, agree with the owner on who pays before the visit.',
      'Keep pets in another room, and move small items off the floor before the cleaner arrives.',
      'Mention any damp wall, loose tile or delicate surface, so it is handled with care.',
    ],
  },
  pest: {
    tower: [
      'Share your society, tower and flat number, and approve the visitor entry before the slot starts.',
      'Note the rooms where you have seen pests, and at what time of day. It shows the expert where to begin.',
      'Ask your neighbours if they have the same problem, as pests move through shared shafts.',
      'Cover food, utensils and fish tanks before the visit, and keep toys out of the treated rooms.',
      'If only a tenant or a helper will be at home, share the number of the person who approves the price.',
      'Tell us about any treatment done in the last three months, by you or by the society.',
      'Clear the space under the sink and beds, because that is where the inspection starts.',
    ],
    house: [
      'Share your house number, floor and a landmark, as numbering can jump from one lane to the next.',
      'Show the expert the drains, the garden and the store room as well, since pests often enter from there.',
      'If the lane is narrow or gated, let us know where a vehicle can stop.',
      'Cover food and utensils, and arrange for children and pets to stay out of the treated rooms.',
      'Tell us whether the ground floor touches soil or a garden, as it changes the treatment.',
      'If the floor is rented, agree with the owner on who pays before the visit.',
      'Take a photo when you see a pest. It helps the expert identify it and bring the right product.',
    ],
  },
  business: {
    tower: [
      'Share the building name, floor and unit number, and ask the building manager how the crew should enter.',
      'Service lifts are often locked after office hours. Arrange one, as the floor scrubber cannot use the stairs.',
      'Name one person who can open the premises, show the crew around and approve the price.',
      'Tell us the hours when the site is empty. The crew size is planned to finish within them.',
      'Send photos of the floors, washrooms and the worst corners. They help us give a closer price before the visit.',
      'Keep a water point and power sockets available, and ask if the building switches off the supply at night.',
      'If your building has its own housekeeping team, tell us what they already do so nothing is charged twice.',
      'Lock away cash, documents and small devices before the crew starts.',
      'Note any wooden, vinyl or natural stone floor when you book, because each one needs its own product.',
      'If you want a weekly or monthly plan, say so before the first clean, so the site is measured once.',
      'Ask about the parking rules for a loading vehicle, as the machines come with the crew.',
    ],
    house: [
      'Share the shop or plot number, the nearest landmark and a spot where a vehicle with machines can stop.',
      'Markets are quiet early in the morning. A slot before the shutters open is the easiest one for everybody.',
      'Name one person who can open the premises, show the crew around and approve the price.',
      'Tell us your weekly off. A closed day gives the crew enough time for floors to dry.',
      'Send photos of the floors, washrooms and the worst corners. They help us give a closer price before the visit.',
      'Check that the water tank is full, because machine scrubbing uses more than a daily mop does.',
      'Move stock and display items away from the walls, or tell us to keep time for it.',
      'Lock away cash, documents and small devices before the crew starts.',
      'Mention if you work from the ground floor, a basement or several levels, as each one is measured separately.',
      'If you want a weekly or monthly plan, say so before the first clean, so the site is measured once.',
      'If a shutter or signboard needs cleaning as well, add it to the booking so a ladder is brought.',
    ],
  },
  villa: {
    tower: [
      'Register the crew at the main gate in advance, with the number of people and the vehicle.',
      'Tell us how many levels your home has, and whether there is a private terrace or garden.',
      'Send photos of the staircase, the largest room and any high glass. They show how many people are needed.',
      'Put away jewellery, papers and fragile decor the evening before, so the crew can start at once.',
      'Point out marble, wooden and polished stone floors, because each one gets a different product.',
      'Check the hours when machines may be used, as a full clean can go on until evening.',
      'If a caretaker will open the house, share their number and yours for approving the price.',
    ],
    house: [
      'Share the plot number, a landmark and a spot where a vehicle with machines and ladders can stop.',
      'Make sure the overhead tank is full in the morning. Terraces and several bathrooms use a lot of water.',
      'Send photos of the staircase, the largest room and any high glass. They show how many people are needed.',
      'Put away jewellery, papers and fragile decor the evening before, so the crew can start at once.',
      'Point out marble, wooden and polished stone floors, because each one gets a different product.',
      'If the house has been closed for some time, get the water and power checked a day before the visit.',
      'Keep dogs in a separate room or outside, as doors stay open while the crew moves between floors.',
      'If a caretaker will open the house, share their number and yours for approving the price.',
      'Tell us which rooms are locked or in daily use, so the crew can plan the order of work.',
      'Mention the lawn, driveway and servant quarters if you want them included.',
    ],
  },
};

const expert = (text: string) => text.replace(/\b([Aa]) technician/g, '$1n expert').replace(/technician/g, 'expert').replace(/Technician/g, 'Expert');

export function homeVisit(kind: HomeServiceCopy['kind'], city: string, area: Area, seed: number): string {
  const unfit = { cleaning: null, pest: null, business: HOME_ONLY, villa: FLAT_ONLY }[kind];
  const own = AREA_VISITS[city]?.[area.name];
  if (own && !unfit?.test(own)) return own;
  if (area.visit && !APPLIANCE.test(area.visit) && !unfit?.test(area.visit)) return expert(area.visit);
  const general = GENERAL[kind][area.homes];
  return general[seed % general.length];
}

// An area's or a city's description, without what it says about appliances.
export const homeText = (text: string) =>
  expert(text.split(/(?<=[.!?]) /).filter((sentence) => !/applian/i.test(sentence)).join(' '));
