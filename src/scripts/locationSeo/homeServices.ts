import { PROPERTY_SERVICE_COPY } from './propertyServices';
import type { ServiceCopy } from './services';

// What the seeded location / sub location pages say about each Home Cleaning
// and Pest Control service. Prices, timings and warranties repeat the service's
// own page on the website (citycalls_frontend: data/services.ts,
// components/services/Cleaning, components/services/PestControl) — change them
// there first.
export interface HomeServiceCopy extends ServiceCopy {
  // business: offices, shops and restaurants. villa: a home with a bigger crew.
  kind: 'cleaning' | 'pest' | 'business' | 'villa';
  // business and villa: what is cleaned there, "offices and shops", and one of
  // them, "your workplace".
  places?: string;
  spot?: string;
  price: {
    // As on the page's badge: "₹1,999" / "Onwards".
    title: string;
    subtitle: string;
    // For the search description: "from ₹1,999".
    short: string;
    // One full sentence.
    text: string;
    // What the final price depends on.
    depends: string;
  };
  // What the customer can count on afterwards: a warranty, or when the room is
  // ready to use. The questions all ask for the same thing in other words.
  promise: { title: string; subtitle: string; short: string; questions: string[]; answer: string };
}

const VISIT = { title: '₹299', subtitle: 'Visit Charge', short: '₹299 visit charge' };

// First match wins, so "Hotel Kitchen Cleaning" is a restaurant's, "Sofa Dry
// Cleaning" comes before "Sofa Shampooing" and the general services come last.
export const HOME_SERVICE_COPY: HomeServiceCopy[] = [
  ...PROPERTY_SERVICE_COPY,
  {
    kind: 'cleaning',
    match: /kitchen/i,
    heading: 'Kitchen Deep Cleaning',
    repair: 'kitchen cleaning',
    repairTitle: 'Kitchen Cleaning',
    item: 'kitchen',
    about: 'Daily wiping does not remove the film of oil that settles on tiles, cabinets and the exhaust. We degrease the whole kitchen and finish every surface with food-safe products.',
    problems: [
      ['Oily wall tiles', 'degreaser is left to soften the film, then scrubbed off the tiles and grout'],
      ['Sticky cabinet doors', 'wiped with a mild degreaser, handles and edges included'],
      ['Cabinets dirty inside', 'cleaned inside too, if you empty them before the visit'],
      ['Dull sink and taps', 'limescale is removed and the steel is polished'],
      ['Greasy hob and slab', 'burnt spills are loosened and lifted without scratching the surface'],
      ['Exhaust fan and chimney hood', 'the outside is degreased; servicing the filter and motor is a separate job'],
      ['Marks on the fridge and microwave', 'the outer surfaces are wiped clean along with the rest'],
    ],
    work: ['Degreasing of wall tiles, slab and backsplash', 'Cabinets cleaned outside, and inside if emptied', 'Sink and tap descaling', 'Outside of the hob, chimney hood, fridge and microwave', 'Floor scrub and a food-safe final wipe'],
    tips: {
      tower: 'In flats with an open kitchen, oil also settles on the nearest living-room wall and the balcony door. Point these out at the start so they are cleaned in the same visit.',
      house: 'Kitchens that open to a courtyard or street collect dust on top of the grease. Regular cleaning is easier after a deep clean if you run the exhaust for ten minutes after cooking.',
    },
    faqs: [
      ['Do you clean inside the kitchen cabinets?', 'Yes, if they are emptied before the visit. Choose cabinet interiors when you book so enough time is kept for it.'],
      ['Are the products safe around food?', 'Yes. Surfaces are finished with food-safe products and wiped down before we leave, so you can cook the same day.'],
    ],
    localFaqs: [
      ['Do you clean modular kitchens in {place}?', 'Yes, both modular and non-modular kitchens. Tell us the size and whether the grease is heavy, so the cleaner brings the right degreasers.'],
      ['Is chimney cleaning part of kitchen cleaning?', 'The outside of the chimney is included. Opening it to clean the filter and motor is done under our chimney repair and cleaning service.'],
      ['How often does a kitchen need deep cleaning?', 'Two or three times a year suits most homes. If you deep-fry often or have no chimney, oil builds up faster.'],
      ['What should I do before the cleaner comes to my kitchen?', 'Clear the slab, empty the cabinets you want cleaned inside, and keep food covered. Water and electricity are all we need from you.'],
    ],
    shortKeywords: ['kitchen cleaning', 'kitchen deep cleaning', 'kitchen cleaning near me'],
    longKeywords: ['kitchen cleaning service in {place}', 'modular kitchen cleaning {place}', 'kitchen tiles oil stain cleaning {place}', 'kitchen deep cleaning price in {place}', 'professional kitchen cleaners {place}'],
    price: { ...VISIT, text: 'The visit charge for kitchen cleaning is ₹299.', depends: 'the size of the kitchen, how heavy the grease is and whether the cabinets are cleaned inside' },
    promise: { title: '3–4 Hours', subtitle: 'Per Kitchen', short: 'food-safe products', questions: ['How long does kitchen cleaning take?', 'How many hours will my kitchen be busy?', 'When can I cook again after the cleaning?'], answer: 'Most kitchens take about 3–4 hours, and longer if the grease is heavy or the kitchen is large. Everything is rinsed and wiped, so you can cook once we finish.' },
  },
  {
    kind: 'cleaning',
    match: /bathroom|washroom|toilet/i,
    heading: 'Bathroom Deep Cleaning',
    repair: 'bathroom cleaning',
    repairTitle: 'Bathroom Cleaning',
    item: 'bathroom',
    about: 'Hard water leaves white scale on tiles, taps and glass that ordinary cleaners cannot shift. We descale, machine-scrub and disinfect the full bathroom.',
    problems: [
      ['White hard water stains', 'a descaler dissolves the mineral layer on tiles, taps and glass'],
      ['Black grout lines', 'scrubbed by machine; damaged grout has to be re-filled separately'],
      ['Bad smell', 'the drain cover, corners and WC base are cleaned and disinfected'],
      ['Dull taps and showers', 'scale is removed and the fittings are polished'],
      ['Yellow marks in the WC', 'descaled and scrubbed under the rim, where stains build up'],
      ['Cloudy glass partition', 'soap film and scale are removed; very old etching may only lighten'],
      ['Slippery floor', 'soap residue is scrubbed off the floor tiles'],
    ],
    work: ['Wall and floor tile descaling', 'Machine scrubbing of grout lines', 'WC, basin and shower cleaning', 'Taps, mirrors and glass polished', 'Disinfection of the full bathroom'],
    tips: {
      tower: 'Bathrooms in towers often have no window, so moisture stays on the tiles and grout darkens. Leaving the exhaust on for a while after a bath keeps them clean for longer.',
      house: 'Homes that use borewell water see scale return faster. Wiping taps and glass dry after use makes the biggest difference between two deep cleans.',
    },
    faqs: [
      ['Will hard water stains come off fully?', 'Most do. Very old etching on glass or tiles may only become lighter, and the cleaner tells you that before starting.'],
      ['Are the bathroom chemicals safe?', 'Yes, once the bathroom has been rinsed. Keep children and pets out while the work is going on.'],
    ],
    localFaqs: [
      ['Can you clean more than one bathroom in {place} in the same visit?', 'Yes. Tell us how many there are when you book, so the slot is long enough for all of them.'],
      ['Can black grout between tiles be cleaned?', 'Machine scrubbing removes most of the blackening. Grout that is broken or missing needs re-grouting, which is a separate job.'],
      ['Do you clean bathrooms before moving in?', 'Yes. Paint marks, cement film and old scale are common in a flat that has been empty, so mention that it is a move-in clean.'],
      ['How often should a bathroom be deep cleaned?', 'Every two to three months works for most families, and more often where the water is very hard.'],
    ],
    shortKeywords: ['bathroom cleaning', 'bathroom deep cleaning', 'bathroom cleaning near me'],
    longKeywords: ['bathroom cleaning service in {place}', 'hard water stain removal {place}', 'toilet cleaning service {place}', 'bathroom tiles cleaning {place}', 'bathroom deep cleaning price {place}'],
    price: { title: '₹599', subtitle: 'Per Bathroom', short: '₹599 per bathroom', text: 'Bathroom cleaning costs ₹599 per bathroom.', depends: 'the number of bathrooms and how much scale has built up' },
    promise: { title: '60–90 Min', subtitle: 'Per Bathroom', short: 'full disinfection', questions: ['How long does one bathroom take?', 'How much time should I keep for the visit?', 'When can we use the bathroom again?'], answer: 'About 60–90 minutes for each bathroom. It can be used as soon as it has been rinsed and the floor is dry.' },
  },
  {
    kind: 'cleaning',
    match: /sofa.*\bdry\b|\bdry\b.*sofa/i,
    heading: 'Sofa Dry Cleaning',
    repair: 'sofa dry cleaning',
    repairTitle: 'Sofa Dry Cleaning',
    item: 'sofa fabric',
    about: 'Velvet, suede and silk blends can shrink or mark if they get wet. We clean them with a dry solvent after testing it on a hidden patch.',
    problems: [
      ['Velvet that looks flat', 'dust is vacuumed out and the pile is brushed back up after cleaning'],
      ['Suede with shiny patches', 'body oil is lifted with solvent, without soaking the fabric'],
      ['Fresh, light stains', 'spot-treated by hand before the full clean'],
      ['Water rings from earlier cleaning', 'treated without adding more water, so the ring does not spread'],
      ['Dusty accent chairs', 'cleaned the same way as the sofa, seams and buttons included'],
      ['Headboards and ottomans', 'cleaned in place when they are made of delicate fabric'],
      ['Guests coming soon', 'the sofa can be used again within minutes, as it is never soaked'],
    ],
    work: ['Fabric check and hidden patch test', 'Vacuuming of seats, seams and cushions', 'Spot treatment of light stains', 'Solvent clean, brushed in by hand', 'Matching chairs and headboards on request'],
    tips: {
      tower: 'Open a balcony door while the sofa is being cleaned. The faint solvent smell clears within an hour when air moves through the flat.',
      house: 'Sofas near a front door or veranda pick up fine dust that wears the fabric. A weekly vacuum on low suction keeps velvet and suede looking new between cleans.',
    },
    faqs: [
      ['Which sofas need dry cleaning instead of shampooing?', "Suede, velvet, silk blends and any fabric with an 'S' (solvent only) on its label. Shampooing these can shrink or mark them."],
      ['Does sofa dry cleaning remove old stains?', 'It works on light and fresh stains. Heavy, set-in stains on fabric that can take water are better handled by shampooing.'],
    ],
    localFaqs: [
      ['Do you dry clean velvet sofas at home in {place}?', 'Yes, the whole job is done in your living room. The expert first tests the solvent on a hidden patch to make sure the colour holds.'],
      ['How do I find out which fabric my sofa has?', 'Look for a tag under the seat cushion or on the base. If there is none, send us a close-up photo and the expert will check it on arrival.'],
      ['Is there any smell after sofa dry cleaning?', 'A faint smell of solvent stays for up to an hour. Keep a window or balcony door open and it goes away.'],
      ['Can you dry clean a leather sofa?', 'Leather needs its own cleaner and conditioner, not a fabric solvent. Choose leather when you book so the right products are brought.'],
    ],
    shortKeywords: ['sofa dry cleaning', 'velvet sofa cleaning', 'sofa dry cleaning near me'],
    longKeywords: ['sofa dry cleaning at home in {place}', 'velvet sofa cleaning service {place}', 'suede sofa cleaning {place}', 'sofa dry cleaning price per seat {place}', 'waterless sofa cleaning {place}'],
    price: { title: '₹399', subtitle: 'Per Seat', short: '₹399 per seat', text: 'Sofa dry cleaning costs ₹399 per seat.', depends: 'the number of seats and the condition of the fabric' },
    promise: { title: 'Ready', subtitle: 'In Minutes', short: 'ready to use in minutes', questions: ['When can we sit on the sofa again?', 'How long does a dry cleaned sofa take to dry?', 'Will the sofa be wet after cleaning?'], answer: 'No water is used, so the sofa is ready within minutes, usually about 15.' },
  },
  {
    kind: 'cleaning',
    match: /sofa/i,
    heading: 'Sofa Cleaning & Shampooing',
    repair: 'sofa cleaning',
    repairTitle: 'Sofa Cleaning',
    item: 'sofa',
    about: 'A fabric sofa holds dust, sweat and food spills deep inside the cushions. We shampoo it with foam and pull the dirt out with an extraction machine.',
    problems: [
      ['Tea, coffee and food stains', 'pre-treated first, then shampooed and extracted'],
      ['Sweat marks on the armrests', 'foam is worked in by brush where hands and heads rest'],
      ['Pet hair and smell', 'vacuumed out, then finished with a non-toxic deodoriser'],
      ['Stale smell', 'dirty water is extracted from inside the cushion, not just the surface'],
      ['Dust allergy', 'deep vacuuming removes dust from seams and under the cushions'],
      ['Faded look', 'much of it is often dirt, which lifts with foam and extraction'],
      ['Old ink or dye marks', 'these may only lighten, and we say so before starting'],
    ],
    work: ['Vacuuming of seats, back and under the cushions', 'Pre-treatment of stains', 'Foam shampoo and hot-water extraction', 'Dining and office chairs on request', 'Deodoriser finish'],
    tips: {
      tower: 'Book a morning slot if your flat gets little breeze. With the fan on and a window open, the sofa is dry by evening.',
      house: 'If the sofa is in a ground-floor room, move it slightly away from the wall for the day so air can dry the back as well.',
    },
    faqs: [
      ['Will every sofa stain come out?', 'Most food, tea and dirt stains do. Very old ink or dye stains may only become lighter, and you are told before the work starts.'],
      ['Is sofa shampooing safe for children and pets?', 'Yes. We use a mild, fabric-safe shampoo and a non-toxic deodoriser. Keep them off the sofa until it is dry.'],
    ],
    localFaqs: [
      ['Do you clean L-shaped and recliner sofas in {place}?', 'Yes, along with sofa cum beds, dining chairs and office chairs. Count the seats when you book, so we plan enough time.'],
      ['Should I choose sofa shampooing or dry cleaning?', 'Shampooing suits cotton, polyester and other everyday fabrics. Velvet, suede and silk blends should be dry cleaned, as water can damage them.'],
      ['How often should a fabric sofa be cleaned?', 'Once or twice a year is enough for most homes. With small children or pets, every three to four months is better.'],
      ['Do you clean leather sofas as well?', 'Yes. Leather gets a separate clean with conditioner, so select leather while booking.'],
    ],
    shortKeywords: ['sofa cleaning', 'sofa shampooing', 'sofa cleaning near me'],
    longKeywords: ['sofa cleaning service in {place}', 'sofa cleaning at home {place}', 'fabric sofa shampooing {place}', 'l shape sofa cleaning {place}', 'sofa stain removal {place}'],
    price: { ...VISIT, text: 'The visit charge for sofa cleaning is ₹299.', depends: 'the number of seats, the fabric and the stains' },
    promise: { title: '4–6 Hours', subtitle: 'To Dry', short: 'fabric-safe shampoo', questions: ['How long does the sofa take to dry?', 'When can we sit on the sofa after shampooing?', 'Will the sofa stay wet for long?'], answer: 'Usually 4–6 hours with a fan on. The machine takes out most of the water, so the cushions are not left soaked.' },
  },
  {
    kind: 'cleaning',
    match: /carpet|\brugs?\b/i,
    heading: 'Carpet & Rug Cleaning',
    repair: 'carpet cleaning',
    repairTitle: 'Carpet Cleaning',
    item: 'carpet',
    about: 'Dust settles at the base of a carpet, where a home vacuum hardly reaches. We shampoo and extract carpets and rugs at your home, with no pickup.',
    problems: [
      ['Wine, tea or food spills', 'treated on the spot first, then shampooed'],
      ['Dust deep in the pile', 'dry vacuuming comes before any water touches the carpet'],
      ['Pet smell', 'shampoo and extraction remove the source from the pile'],
      ['Grey walking tracks', 'brushed with shampoo and lifted, so the colour evens out'],
      ['Dust after renovation', 'extra vacuuming, as cement dust hardens when it gets wet'],
      ['Handmade and Persian rugs', 'cleaned with a gentler, low-moisture process'],
      ['Flattened pile', 'groomed back up at the end of the clean'],
    ],
    work: ['Dry vacuuming of the full carpet', 'Stain pre-treatment', 'Shampoo and hot-water extraction', 'Low-moisture care for handmade rugs', 'Grooming of the pile'],
    tips: {
      tower: 'Rugs dry fastest in moving air. A balcony door left open with the fan on works better than direct sun, which can fade the colours.',
      house: 'If a rug lies on the ground floor, lift one corner before the visit. Damp underneath should be dried first, or the smell comes back.',
    },
    faqs: [
      ['Do you take the carpet away for cleaning?', 'No, everything is done at your home. Wall-to-wall carpets stay exactly where they are.'],
      ['Can Persian or handmade rugs be cleaned at home?', 'Yes, with a gentler process that uses little moisture. Mention it when you book so the right equipment is brought.'],
    ],
    localFaqs: [
      ['Do you clean office carpets in {place}?', 'Yes, including carpet tiles and wall-to-wall carpets. Share the area in square feet and a time when the floor is empty.'],
      ['How is the carpet measured for the price?', 'By square foot. The expert measures length and width in front of you and confirms the price before starting.'],
      ['How often should a carpet be shampooed?', 'Once a year is enough for a bedroom rug. Living-room carpets, or homes with pets, do better with two cleans a year.'],
      ['Should I move the furniture off the carpet?', 'Please move small items such as tables and chairs. Heavy furniture can stay, and we clean around it.'],
    ],
    shortKeywords: ['carpet cleaning', 'rug cleaning', 'carpet cleaning near me'],
    longKeywords: ['carpet cleaning service in {place}', 'carpet shampooing at home {place}', 'rug cleaning service {place}', 'office carpet cleaning {place}', 'carpet cleaning price per sq ft {place}'],
    price: { title: '₹15', subtitle: 'Per Sq Ft', short: '₹15 per sq ft', text: 'Carpet cleaning costs ₹15 per square foot.', depends: 'the measured area and the type of carpet' },
    promise: { title: '6–8 Hours', subtitle: 'To Dry', short: 'cleaned at your home', questions: ['How long does the carpet take to dry?', 'When can we walk on the carpet again?', 'Will the carpet be dry the same day?'], answer: 'Around 6–8 hours with a fan on. Avoid walking on it until it feels dry.' },
  },
  {
    kind: 'cleaning',
    match: /mattress/i,
    heading: 'Mattress Cleaning',
    repair: 'mattress cleaning',
    repairTitle: 'Mattress Cleaning',
    item: 'mattress',
    about: 'A mattress collects sweat, dead skin and dust mites that a bedsheet does not stop. We vacuum, treat it with UV light and extract the dirt from both sides.',
    problems: [
      ['Dust mite allergy', 'high-suction vacuuming and UV treatment, then an anti-allergen spray'],
      ['Sweat stains', 'spot-cleaned and extracted; old ones usually lighten a lot'],
      ['Urine marks', 'fresh marks come out, and the smell is treated along with the stain'],
      ['Musty smell', 'moisture and dirt are pulled out of the upper layers'],
      ['After an illness', 'both sides are cleaned and treated before the bed is used again'],
      ['PG and guest-room beds', 'several mattresses can be cleaned in one visit'],
      ['Pillows and headboards', 'cleaned along with the mattress on request'],
    ],
    work: ['High-suction vacuuming of both sides', 'UV treatment', 'Stain spot-cleaning', 'Extraction of the remaining dirt', 'Anti-allergen spray'],
    tips: {
      tower: 'Strip the bed and open the window before the visit. A room with moving air has the mattress ready well before bedtime.',
      house: 'Ground-floor bedrooms can be damp. Stand the mattress upright for an hour once a month, so its underside airs out too.',
    },
    faqs: [
      ['How often should a mattress be cleaned?', 'Every six months, or every three months if someone at home has asthma or a dust allergy.'],
      ['Do you clean both sides of the mattress?', 'Yes, both sides and the edges, unless the mattress is made to be used on one side only.'],
    ],
    localFaqs: [
      ['Do you clean mattresses for PGs and hotels in {place}?', 'Yes. Tell us how many there are and their sizes, so we plan the time and the number of cleaners.'],
      ['Can memory foam and latex mattresses be cleaned?', 'Yes. They are cleaned with less moisture, as foam takes longer to dry than a spring mattress.'],
      ['Will old urine stains come out of a mattress?', 'Fresh stains usually come out. Old ones become much lighter, and the smell is treated at the same time.'],
      ['What should I do before the mattress is cleaned?', 'Remove the sheets and covers, and keep some space around the bed so the mattress can be turned over.'],
    ],
    shortKeywords: ['mattress cleaning', 'mattress deep cleaning', 'mattress cleaning near me'],
    longKeywords: ['mattress cleaning service in {place}', 'mattress cleaning at home {place}', 'dust mite mattress cleaning {place}', 'mattress stain removal {place}', 'king size mattress cleaning {place}'],
    price: { title: '₹599', subtitle: 'Per Mattress', short: '₹599 per mattress', text: 'Mattress cleaning costs ₹599 per mattress.', depends: 'the number of mattresses and the stains on them' },
    promise: { title: '3–4 Hours', subtitle: 'To Dry', short: 'UV treatment included', questions: ['When can we sleep on the mattress again?', 'How long does the mattress take to dry?', 'Can the mattress be used the same night?'], answer: 'In about 3–4 hours, once it is fully dry. A morning or afternoon slot means it is ready by night.' },
  },
  {
    kind: 'pest',
    match: /termite/i,
    heading: 'Termite Control & Treatment',
    repair: 'termite control',
    repairTitle: 'Termite Control',
    item: 'termite',
    about: 'Termites eat wood from the inside, so the damage often shows only after months. We drill, fill and seal the wall and floor joints to cut the colony off from your woodwork.',
    problems: [
      ['Mud tubes on walls', 'a sign that termites are moving between the soil and wood'],
      ['Hollow-sounding door frames', 'the wood has been eaten from inside, behind a thin surface'],
      ['Powder near furniture', 'often termite droppings, and a reason to have the piece checked'],
      ['Wings near windows', 'winged termites have left a nest close by to start new ones'],
      ['Doors that jam', 'damaged or damp frames swell and change shape'],
      ['Bubbling paint or skirting', 'termites may be moving behind the surface'],
      ['Damaged wardrobes', 'usually starts at the back panel, where it touches the wall'],
    ],
    work: ['Inspection of walls, floors, frames and furniture', 'Drilling along wall and floor joints', 'Filling with termiticide and sealing', 'Spray on wooden surfaces', 'Follow-up checks under the warranty'],
    tips: {
      tower: 'Higher floors are not free of termites, as they travel through pipe shafts and wooden fittings. Check the back of wardrobes that touch a bathroom wall.',
      house: 'Ground floors and homes with a garden are at most risk. Keep firewood, cartons and old furniture away from the walls, since they lead termites indoors.',
    },
    faqs: [
      ['How do I know if I have termites?', 'Look for mud tubes on walls, wood that sounds hollow, powder near furniture and small wings left near windows.'],
      ['What is drill-fill-seal treatment?', 'Small holes are drilled along the wall and floor joints, filled with termiticide and sealed. This makes a barrier the colony cannot cross.'],
    ],
    localFaqs: [
      ['Do you treat termites in furniture in {place}?', 'Yes. Wooden furniture, frames and wardrobes are sprayed along with the drilling work, so the termites do not simply move to another piece.'],
      ['Can termite treatment be done before construction or interiors?', 'Yes, and it is the best time for it. The soil or walls are treated before flooring and woodwork go in.'],
      ['How long does termite treatment take?', 'Usually 3–5 hours for a 2–3 BHK. It depends on how many wall and floor joints need drilling.'],
      ['Will the drill holes be visible?', 'The holes are small and are sealed after filling. Ask the expert to match the filler to your floor or skirting.'],
    ],
    shortKeywords: ['termite control', 'termite treatment', 'termite control near me'],
    longKeywords: ['termite treatment service in {place}', 'deemak treatment in {place}', 'anti termite treatment {place}', 'termite control for wooden furniture {place}', 'termite treatment price in {place}'],
    price: { ...VISIT, text: 'The visit charge for a termite inspection is ₹299.', depends: 'the size of the home and how many joints need drilling' },
    promise: { title: 'Up to 5-Year', subtitle: 'Warranty', short: 'warranty up to 5 years', questions: ['Is there a warranty on termite treatment?', 'What if termites come back?', 'How long is the treatment covered?'], answer: 'Yes, you get a written warranty of up to 5 years on the areas that are covered, with follow-up checks. Ask the expert which period applies to your home before the work starts.' },
  },
  {
    kind: 'pest',
    match: /cockroach/i,
    heading: 'Cockroach Control & Treatment',
    repair: 'cockroach control',
    repairTitle: 'Cockroach Control',
    item: 'cockroach',
    about: 'A spray kills only the cockroaches you can see. We place odourless gel bait where they hide, and they carry it back to the rest of the colony.',
    problems: [
      ['Small brown cockroaches', 'German cockroaches, which breed in cabinet hinges and behind the fridge'],
      ['Large cockroaches in the bathroom', 'American cockroaches that come up through drains'],
      ['Sightings in daylight', 'a sign that the hiding places are already full'],
      ['Black specks in drawers', 'droppings that show where gel has to be placed'],
      ['They return after every spray', 'the eggs and the nest were never reached'],
      ['Cockroaches in the microwave or fridge', 'they like the warmth near the motor, so gaps around it are baited'],
      ['A stale, oily smell', 'comes from a large colony behind cabinets or under the sink'],
    ],
    work: ['Check of kitchen, bathrooms and drains', 'Gel bait in hinges, cracks and corners', 'Treatment under the sink and behind the fridge', 'Advice on sealing entry points', 'Free re-treatment within the warranty'],
    tips: {
      tower: 'Cockroaches move between flats through shared pipe shafts. If your neighbours have them too, treating both homes in the same week works much better.',
      house: 'Most cockroaches in houses enter from outdoor drains. Cover the drain openings with a fine mesh and keep them covered at night.',
    },
    faqs: [
      ['Do I need to empty my kitchen for gel treatment?', 'No. The gel goes into cracks and hinges, so food and utensils can stay. Just keep the counters clear.'],
      ['Why do I see more cockroaches after the treatment?', 'This is normal for 2–3 days, because the gel drives them out of hiding. The number drops sharply within a week.'],
    ],
    localFaqs: [
      ['Do you treat restaurants and offices in {place}?', 'Yes, for homes, restaurants and offices. For a food business, tell us when the kitchen is closed so the gel is placed without a rush.'],
      ['How soon will the cockroaches be gone?', 'Most homes are free of them in 7–10 days, as the bait spreads through the colony.'],
      ['Is the cockroach gel safe around children?', 'It is odourless and placed in cracks out of reach. Do not wipe those spots, and keep children from touching them.'],
      ['Can I clean my kitchen after the gel is applied?', 'Yes, but do not wash the corners and hinges where the gel was placed. Cleaning them removes the bait.'],
    ],
    shortKeywords: ['cockroach control', 'cockroach treatment', 'cockroach control near me'],
    longKeywords: ['cockroach pest control in {place}', 'cockroach gel treatment {place}', 'kitchen cockroach treatment {place}', 'cockroach control service price {place}', 'german cockroach treatment {place}'],
    price: { ...VISIT, text: 'The visit charge for cockroach control is ₹299.', depends: 'the size of the home and how far the cockroaches have spread' },
    promise: { title: '3-Month', subtitle: 'Warranty', short: '3-month warranty', questions: ['Is there a warranty on cockroach control?', 'What if the cockroaches return?', 'How long is the gel treatment covered?'], answer: 'The treatment has a 3-month warranty. If cockroaches come back in that time, we treat your home again free of charge.' },
  },
  {
    kind: 'pest',
    match: /mosquito/i,
    heading: 'Mosquito Control & Fogging',
    repair: 'mosquito control',
    repairTitle: 'Mosquito Control',
    item: 'mosquito',
    about: 'Mosquitoes breed in a few spoonfuls of still water. We spray indoors, fog outdoors and treat the water where the larvae grow.',
    problems: [
      ['Bites in the evening', 'adult mosquitoes rest behind curtains and under beds during the day'],
      ['Mosquitoes on the balcony', 'plant trays and coolers often hold the water they breed in'],
      ['Larvae in stored water', 'the small wriggling threads turn into mosquitoes within days'],
      ['More of them after rain', 'water stands in roof corners, tyres and blocked drains'],
      ['Mosquitoes in the basement', 'damp, dark parking areas give them a place to rest'],
      ['Parks and common areas', 'treated for societies on a planned schedule'],
      ['Worry about dengue', 'removing breeding water matters as much as killing adult mosquitoes'],
    ],
    work: ['Check for breeding spots', 'Indoor residual spray', 'Outdoor fogging', 'Larvicide in still water and drains', 'A short report with prevention tips'],
    tips: {
      tower: 'In a tower, the usual breeding spots are plant trays, AC drip buckets and the shaft. Empty the trays twice a week, and ask your society to treat the basement and garden.',
      house: 'Check the terrace tank lid, the cooler and any old tyres or pots. Water left for a week is long enough for a new batch of mosquitoes.',
    },
    faqs: [
      ['Is mosquito fogging safe to breathe?', 'Stay indoors with the windows closed for about 30 minutes after outdoor fogging. Rooms sprayed inside should stay closed for 2 hours.'],
      ['Can you stop mosquitoes from breeding?', 'Yes. Larvicide in still water, drains and tanks kills the larvae before they become adults.'],
    ],
    localFaqs: [
      ['Do you do mosquito fogging for societies in {place}?', 'Yes. Parks, basements, drains and water bodies are treated on a scheduled plan. The society office can call us for a visit.'],
      ['Which months need mosquito treatment the most?', 'July to November, when rainwater collects and dengue cases rise. A treatment before the monsoon also helps.'],
      ['Is indoor mosquito spray safe for pets?', 'Yes, once it has dried. Keep pets out of the treated rooms for about 2 hours and cover fish tanks.'],
      ['What can I do at home between two treatments?', 'Empty plant trays and coolers every few days, cover stored water and keep the drains flowing.'],
    ],
    shortKeywords: ['mosquito control', 'mosquito fogging', 'mosquito control near me'],
    longKeywords: ['mosquito fogging service in {place}', 'mosquito control for society {place}', 'dengue mosquito spray {place}', 'mosquito treatment for home {place}', 'mosquito larvae control {place}'],
    price: { ...VISIT, text: 'The visit charge for mosquito control is ₹299.', depends: 'the size of the area and the need for fogging outside' },
    promise: { title: '3–4 Weeks', subtitle: 'Spray Lasts', short: 'spray lasts 3–4 weeks', questions: ['How long does mosquito treatment last?', 'How often should the treatment be repeated?', 'Is one mosquito treatment enough?'], answer: 'The indoor spray works for about 3–4 weeks. During the monsoon we suggest one treatment a month.' },
  },
  {
    kind: 'pest',
    match: /bed[ -]?bug/i,
    heading: 'Bed Bug Treatment',
    repair: 'bed bug treatment',
    repairTitle: 'Bed Bug Treatment',
    item: 'bed bug',
    about: 'Bed bug eggs survive a single spray, which is why the bites start again after two weeks. We treat the home twice, the second time once those eggs have hatched.',
    problems: [
      ['Bites in a line', 'bed bugs feed at night and often bite several times in a row'],
      ['Dark spots on the sheet', 'droppings left near the seams where they hide'],
      ['Bugs in the mattress seam', 'the most common hiding place, along with the bed joints'],
      ['Sofa infestation', 'they move wherever people sit for a long time'],
      ['After travel or a hotel stay', 'they come home inside luggage and clothes'],
      ['Second-hand furniture', 'often how bed bugs enter a home that was clean'],
      ['A sweet, musty smell', 'noticed when many of them live in one room'],
    ],
    work: ['Inspection of beds, sofas and headboards', 'First treatment of mattress, frame and crevices', 'Second treatment after about 15 days', 'Fabric-safe, odourless chemicals', 'Advice on washing linen and curtains'],
    tips: {
      tower: 'If you have just moved in, check the bed and wardrobe joints before unpacking. Bed bugs left by an earlier tenant can live for months without food.',
      house: 'In shared homes and PGs, treat every bedroom on the floor together. Bugs from an untreated room walk back within days.',
    },
    faqs: [
      ['Why are two bed bug treatments needed?', 'The eggs survive most sprays. The second round, about 15 days later, kills the bugs that hatch in between.'],
      ['Do I have to throw away my mattress?', 'No. Mattresses and sofas are treated where they are, and the chemical is safe on fabric once dry.'],
    ],
    localFaqs: [
      ['Do you treat PGs and hotels for bed bugs in {place}?', 'Yes. Share the number of rooms and beds, so all of them are treated on the same day.'],
      ['How should I prepare my room for bed bug treatment?', 'Wash bed linen and curtains in hot water, empty the space under the bed and clear the area around sofas.'],
      ['Can bed bugs spread to other rooms?', 'Yes, through clothes, bags and gaps along the wall. Tell us about bites in any other room so it is checked as well.'],
      ['Are bed bugs a sign of a dirty home?', 'No. They travel in luggage and furniture and can enter any home. Quick treatment matters more than cleaning.'],
    ],
    shortKeywords: ['bed bug treatment', 'bed bug control', 'bed bug treatment near me'],
    longKeywords: ['bed bug treatment service in {place}', 'khatmal treatment in {place}', 'bed bugs pest control {place}', 'bed bug treatment price {place}', 'mattress bed bug spray {place}'],
    price: { ...VISIT, text: 'The visit charge for bed bug treatment is ₹299.', depends: 'the number of beds and rooms to be treated' },
    promise: { title: '45-Day', subtitle: 'Warranty', short: '45-day warranty', questions: ['Is there a warranty on bed bug treatment?', 'What if the bites start again?', 'When can we sleep in the room again?'], answer: 'The two-round treatment has a 45-day warranty. After each round, keep the room closed for 3–4 hours and air it before you sleep there.' },
  },
  {
    kind: 'pest',
    match: /pest/i,
    heading: 'Pest Control Services',
    repair: 'pest control',
    repairTitle: 'Pest Control',
    item: 'pest',
    about: 'Cockroaches, ants, spiders, lizards and silverfish each hide in different places. We inspect the home first, then use gel and spray only where they live and enter.',
    problems: [
      ['Ants in the kitchen', 'the trail is followed to its entry point and treated there'],
      ['Cockroaches', 'gel bait in hinges and cracks reaches the ones you do not see'],
      ['Spiders and webs', 'corners, lofts and balcony ceilings are treated'],
      ['Lizards', 'fewer insects to eat and closed gaps keep them away'],
      ['Silverfish in cupboards', 'damp shelves and book racks are where they live'],
      ['Pests after renovation', 'dust, leftover material and open gaps let them in'],
      ['Insects from the balcony', 'door frames and drains are the usual way in'],
    ],
    work: ['Inspection of entry points and hiding places', 'Gel treatment in the kitchen', 'Targeted spray in bathrooms and corners', 'Government-approved, odourless chemicals', 'Aftercare tips for each room'],
    tips: {
      tower: 'Pipe shafts, balcony drains and the kitchen duct are the main entry points in a flat. Ask the expert to check all three, even if you see pests in one room only.',
      house: 'Houses have more ways in: gaps under doors, drains and garden walls. Closing the larger gaps after the treatment makes it last longer.',
    },
    faqs: [
      ['Is pest control safe for children and pets?', 'Yes. We use government-approved, low-toxicity chemicals. Keep children and pets out of the treated rooms for 2–3 hours.'],
      ['Do we need to leave the house during pest control?', 'Not for gel treatment. Where spray is used, keep the room closed for about 2 hours.'],
    ],
    localFaqs: [
      ['Do you do pest control for shops and offices in {place}?', 'Yes, for homes, offices and shops. Share the area and your closing time, so the work is done when the place is empty.'],
      ['How long does general pest control take?', 'About 60–90 minutes for a 2–3 BHK. A bigger home or a heavy infestation takes longer.'],
      ['Which pests does general pest control cover?', 'Cockroaches, ants, spiders, lizards and silverfish. Termites, bed bugs and mosquitoes need their own treatment.'],
      ['How often should pest control be done at home?', 'Every three to four months suits most homes, with one treatment just before the monsoon.'],
    ],
    shortKeywords: ['pest control', 'pest control service', 'pest control near me'],
    longKeywords: ['pest control service in {place}', 'home pest control {place}', 'ants and spider treatment {place}', 'pest control price in {place}', 'office pest control {place}'],
    price: { ...VISIT, text: 'The visit charge for pest control is ₹299.', depends: 'the size of the home and the pests found' },
    promise: { title: '3-Month', subtitle: 'Warranty', short: '3-month warranty', questions: ['Is there a warranty on pest control?', 'What if the pests come back?', 'How long is the pest treatment covered?'], answer: 'The treatment has a 3-month warranty. If the problem returns in that time, we treat it again free of charge.' },
  },
  {
    kind: 'cleaning',
    match: /(home|house|full|deep)[ -]?(deep )?clean/i,
    heading: 'Home Deep Cleaning',
    repair: 'home cleaning',
    repairTitle: 'Home Cleaning',
    item: 'home',
    about: 'Fans, window tracks, skirting and the space behind furniture are missed in daily cleaning. A trained crew covers every room, from the ceiling fans down to the floor.',
    problems: [
      ['Dusty fans and lights', 'cleaned first, so the dust does not fall on finished floors'],
      ['Dull floors', 'scrubbed by machine to lift dirt that mopping leaves behind'],
      ['Greasy kitchen', 'tiles, slab and cabinet fronts are degreased'],
      ['Stained bathrooms', 'tiles, taps and the WC are descaled and scrubbed'],
      ['Window tracks and balconies', 'dust is brushed out, then washed or wiped'],
      ['Paint and cement marks', 'common after renovation, and removed by hand from floors and glass'],
      ['An empty flat before moving in', 'cleaned faster and deeper, as nothing blocks the corners'],
    ],
    work: ['Dusting of fans, lights and furniture', 'Machine scrubbing of floors', 'Kitchen and bathroom degreasing and descaling', 'Windows, balconies and switchboards', 'Final walkthrough of every room with you'],
    tips: {
      tower: 'If you are moving in, book the clean before the furniture arrives. An empty flat takes less time, and the corners, balconies and cupboards are easy to reach.',
      house: 'In a house with stairs, a terrace or a courtyard, mention these while booking. They need extra time and are not counted in the number of rooms.',
    },
    faqs: [
      ['Do I need to arrange anything for the crew?', 'Only water and electricity. The crew brings the machines, tools and cleaning products.'],
      ['Are the cleaning products safe for children and pets?', 'Yes, once the surfaces are dry. Keep them in another room while the crew is working.'],
    ],
    localFaqs: [
      ['Do you clean empty flats for move-in in {place}?', 'Yes. Choose move-in or move-out cleaning and mark the home as unfurnished, so the right crew is sent.'],
      ['Do you clean homes after renovation?', 'Yes. Tell us about paint, cement or wood dust, because it needs different tools and more time.'],
      ['Which rooms are covered in full home cleaning?', 'Living room, bedrooms, kitchen, bathrooms and balconies. Wardrobes are cleaned on the outside.'],
      ['How many people come for a home cleaning?', 'Usually a crew of 2–4, depending on the size of the home and how it is furnished.'],
    ],
    shortKeywords: ['home cleaning', 'home deep cleaning', 'home cleaning near me'],
    longKeywords: ['home deep cleaning service in {place}', 'house cleaning services {place}', 'full home cleaning price {place}', 'move in cleaning {place}', '2 bhk flat deep cleaning {place}'],
    price: { title: '₹1,999', subtitle: 'Onwards', short: 'from ₹1,999', text: 'Home cleaning starts at ₹1,999.', depends: 'the number of rooms, the furniture and how dirty the home is' },
    promise: { title: '4–6 Hours', subtitle: 'For 2–3 BHK', short: 'done in one visit', questions: ['How long does full home cleaning take?', 'Will the whole home be cleaned in one day?', 'How many hours should I keep free?'], answer: 'About 4–6 hours for a 2–3 BHK, depending on the furniture and how dirty it is. At the end we check every room with you.' },
  },
];
