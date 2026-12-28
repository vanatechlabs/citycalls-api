import { HOME_SERVICE_COPY } from './homeServices';

// What the seeded location / sub location pages say about each Home Appliance
// service (Home Cleaning and Pest Control: homeServices.ts). Matched on the Navbar List name, because a service's website path
// can differ between servers (/services/ac-service, /services/ac-repair-in-…).
export type HomeType = 'tower' | 'house';

export interface ServiceCopy {
  match: RegExp;
  // Page heading, e.g. "AC Repair & Service" → "… in Indirapuram, Ghaziabad".
  heading: string;
  // What people type into Google, in sentence and title form.
  repair: string;
  repairTitle: string;
  // "your AC", "AC problems".
  item: string;
  about: string;
  // Problem → what usually causes it. Each page shows five of them.
  problems: [string, string][];
  work: string[];
  // Advice that depends on the kind of homes in the area.
  tips: Record<HomeType, string>;
  faqs: [string, string][];
  // Longer searches, asked and answered on the page ("{place}" is filled in).
  localFaqs: [string, string][];
  // Searches of two or three words, then longer ones ("{place}" is filled in).
  shortKeywords: string[];
  longKeywords: string[];
}

export const SERVICE_COPY: ServiceCopy[] = [
  {
    match: /refrigerator|fridge/i,
    heading: 'Refrigerator Repair & Service',
    repair: 'refrigerator repair',
    repairTitle: 'Refrigerator Repair',
    item: 'refrigerator',
    about: 'A refrigerator that stops cooling can spoil a week of food in a day. We repair single-door, double-door, side-by-side and inverter models of all major brands.',
    problems: [
      ['Not cooling', 'low gas, a failed thermostat or a weak compressor'],
      ['Freezer works but the lower section is warm', 'a blocked air duct or a failed fan'],
      ['Ice build-up', 'a defrost fault or a door that does not seal'],
      ['Water leakage', 'a blocked drain or a cracked tray'],
      ['Loud noise', 'a worn fan motor or a struggling compressor'],
      ['Running all the time', 'dirty condenser coils or a gas leak'],
      ['Not starting', 'a faulty relay, wiring or control board'],
    ],
    work: ['Full check of the cooling system', 'Gas leak check and refill', 'Thermostat, fan, relay and compressor repair', 'Defrost and drain repair', 'Door seal replacement'],
    tips: {
      tower: 'Kitchens in apartments are often compact, so the fridge sits close to the wall. Leave a few inches behind it. Trapped heat makes the compressor work harder and is a common reason for weak cooling.',
      house: 'If the fridge stands near a kitchen window, in a store room or on a veranda, direct sun and dust reduce its cooling. Voltage swings also damage compressors, so a stabiliser is worth having.',
    },
    faqs: [
      ['Should I switch off my fridge if it is not cooling?', 'If it is clicking, smells burnt or trips the power, switch it off at the socket. Otherwise leave it on, keep the door closed and move milk and cooked food somewhere cold until the technician arrives.'],
      ['Is it better to repair or replace an old refrigerator?', 'Thermostat, fan, gas and door seal faults are usually worth repairing. If the compressor has failed on a very old fridge, we tell you the cost first so you can compare it with a new one.'],
    ],
    localFaqs: [
      ['Do you refill fridge gas in {place}?', 'Yes. We first look for the leak and seal it, then refill the gas that matches your model. A refill without fixing the leak lasts only a short time.'],
      ['Do you repair double-door and side-by-side fridges in {place}?', 'Yes, along with single-door and inverter models. Share the model number from the sticker inside the door, as parts differ between them.'],
      ['Why is my fridge not cooling but the light is on?', 'The light only shows that power is reaching the fridge. Weak cooling usually comes from a failed fan, thermostat or relay, low gas or a tired compressor.'],
      ['Can a fridge compressor be replaced at home?', 'In most cases, yes. We test the relay and wiring first, because they are cheaper to fix and show the same signs as a failed compressor.'],
    ],
    shortKeywords: ['refrigerator repair', 'fridge repair', 'fridge repair near me'],
    longKeywords: ['refrigerator repair in {place}', 'fridge gas filling in {place}', 'fridge not cooling repair {place}', 'double door refrigerator repair {place}', 'refrigerator technician near me in {place}'],
  },
  {
    match: /\bac\b|air condition/i,
    heading: 'AC Repair & Service',
    repair: 'AC repair',
    repairTitle: 'AC Repair',
    item: 'AC',
    about: 'Regular servicing keeps an AC cooling well and the power bill down. We repair, service, install and uninstall split, window and inverter ACs of all major brands.',
    problems: [
      ['Not cooling', 'a gas leak, dirty coils or a weak capacitor'],
      ['Water dripping indoors', 'a blocked drain pipe or a frozen coil'],
      ['Cooling is slow', 'clogged filters or low gas pressure'],
      ['Loud noise', 'a loose fan, worn bearings or debris inside'],
      ['Bad smell', 'dust and mould on the filter and coil'],
      ['Switching off by itself', 'an overheating compressor or a sensor fault'],
      ['Not turning on', 'a remote, wiring or circuit board fault'],
    ],
    work: ['Filter, coil and drain cleaning', 'Gas pressure check, leak repair and refill', 'Capacitor, fan motor and circuit board repair', 'Installation, uninstallation and shifting', 'Cooling check before the technician leaves'],
    tips: {
      tower: 'In high-rise flats the outdoor unit is often on a balcony ledge or in a service shaft. Tell us its position and your floor when you book, so the technician brings the right ladder and safety gear.',
      house: 'Outdoor units on an open terrace collect dust and take direct sun all day. A shade above the unit and a wash of the outdoor coil before summer make a clear difference to cooling.',
    },
    faqs: [
      ['How often should an AC be serviced?', 'Twice a year suits most homes: once before summer and once after the monsoon. Homes near busy roads or construction may need it more often because filters clog faster.'],
      ['Does an AC need a gas refill every year?', 'No. The gas runs in a closed system, so it only drops if there is a leak. We look for the leak and repair it before refilling, otherwise the gas escapes again.'],
    ],
    localFaqs: [
      ['Do you do AC gas refill in {place}?', 'Yes. The technician checks the gas pressure, finds and repairs the leak, and then refills the gas your AC uses, such as R32 or R410A.'],
      ['Can you install, remove or shift a split AC in {place}?', 'Yes. We do installation, uninstallation and shifting for split and window ACs. Tell us both addresses if you are moving home, and whether you need extra copper pipe.'],
      ['Why is my split AC running but not cooling?', 'Start with the filters and the mode on the remote. If both are fine, the usual causes are low gas, a dirty outdoor coil or a weak capacitor.'],
      ['Why is water dripping from my indoor unit?', 'The drain pipe is probably blocked, or the coil is freezing because of dirt or low gas. Switch the AC off and keep the area below dry until it is checked.'],
    ],
    shortKeywords: ['ac repair', 'ac service', 'ac repair near me'],
    longKeywords: ['ac repair in {place}', 'ac service in {place}', 'ac gas refill in {place}', 'split ac not cooling repair {place}', 'ac installation and uninstallation {place}', 'same day ac technician {place}'],
  },
  {
    match: /washing/i,
    heading: 'Washing Machine Repair & Service',
    repair: 'washing machine repair',
    repairTitle: 'Washing Machine Repair',
    item: 'washing machine',
    about: 'A washing machine that will not spin or drain holds up the whole house. We repair front-load, top-load and semi-automatic machines of all major brands.',
    problems: [
      ['Not spinning', 'a worn belt, a weak motor or a door lock fault'],
      ['Not draining', 'a clogged filter or a failed drain pump'],
      ['Shaking and noise', 'worn bearings, weak shock absorbers or an uneven floor'],
      ['Error code on the display', 'a sensor, door lock or circuit board fault'],
      ['Water not filling', 'a blocked inlet valve or low water pressure'],
      ['Water leakage', 'a torn door gasket or a loose hose'],
      ['Clothes come out very wet', 'an unbalanced load or a spin fault'],
    ],
    work: ['Diagnosis with a test wash', 'Belt, bearing and motor repair', 'Drain pump and inlet valve replacement', 'Door lock and gasket replacement', 'Circuit board repair'],
    tips: {
      tower: 'In flats the machine usually sits on a balcony or in a utility area. A level floor stops most of the shaking neighbours hear, and a clear drain outlet prevents water backing up on to the balcony.',
      house: 'Where water comes from a borewell or an overhead tank, scale builds up in the inlet valve and drum. Cleaning the inlet filter and descaling the drum regularly prevents many breakdowns.',
    },
    faqs: [
      ['Can a washing machine be repaired at home?', 'Yes. Most faults, including pump, belt, valve and door lock problems, are fixed at home in one visit. If a part has to be ordered, we tell you before going ahead.'],
      ['Why does my washing machine shake so much?', 'The usual reasons are an overloaded drum, an uneven floor or worn shock absorbers. Try a smaller load first. If it still shakes, stop using it so the drum bearing is not damaged.'],
    ],
    localFaqs: [
      ['Do you repair front-load washing machines in {place}?', 'Yes, as well as top-load and semi-automatic machines. If the display shows an error code, share it when you book, because it points to the faulty part.'],
      ['Why is my top-load washing machine not spinning?', 'It may be an unbalanced load, a worn belt, a lid switch fault or a weak motor. Try a smaller load first. If the drum still does not spin, it needs a check.'],
      ['Can you install a new washing machine in {place}?', 'Yes. We level the machine, connect the inlet and drain, and run a test wash. Please keep a tap, a drain outlet and a power point ready.'],
      ['Why is water left in the drum after a wash?', 'The drain filter or pump is usually clogged, often by coins, hair or lint. A bent drain pipe can cause it too.'],
    ],
    shortKeywords: ['washing machine repair', 'washing machine service', 'washing machine repair near me'],
    longKeywords: ['washing machine repair in {place}', 'front load washing machine repair {place}', 'top load washing machine not spinning {place}', 'washing machine technician near me in {place}'],
  },
  {
    match: /television|\btv\b/i,
    heading: 'TV Repair & Service',
    repair: 'TV repair',
    repairTitle: 'TV Repair',
    item: 'TV',
    about: 'Moving a large TV to a repair shop is risky, so we repair it at home. We work on LED, LCD and Smart TVs of all major brands.',
    problems: [
      ['No picture but sound works', 'a failed backlight or panel connection'],
      ['Lines on the screen', 'a loose ribbon cable or a panel fault'],
      ['No sound', 'a speaker or audio board fault'],
      ['Not turning on', 'a power board fault, often after a voltage surge'],
      ['Smart TV not connecting', 'outdated software or a Wi-Fi module fault'],
      ['Restarting again and again', 'a main board or software fault'],
      ['HDMI port not working', 'a worn port or a main board fault'],
    ],
    work: ['Panel and backlight diagnosis', 'Power board and main board repair', 'Speaker and HDMI port repair', 'Smart TV software update', 'Wall mounting and installation'],
    tips: {
      tower: 'Many flats have the TV fixed to a wall unit or a partition wall. Tell us if yours is wall-mounted and its screen size, so the technician can plan to take it down safely.',
      house: 'Lightning and voltage surges travel through dish and cable lines as well as the power socket. Unplug both during storms, and use a surge protector for the TV and set-top box.',
    },
    faqs: [
      ['Can a cracked TV screen be repaired?', 'A cracked panel cannot be repaired, only replaced, and that often costs close to a new TV. We check the price of the panel and tell you before you decide.'],
      ['Do you repair LED TVs at home?', 'Yes. Power board, backlight, sound and port faults are usually repaired at home. If a board needs bench work, the technician explains this and takes your approval first.'],
    ],
    localFaqs: [
      ['Do you repair LED and Smart TVs in {place}?', 'Yes. We check power, display, sound, port and software faults at home. Tell us the brand and screen size so the technician can plan the visit.'],
      ['Can you mount a TV on the wall in {place}?', 'Yes. Tell us the screen size and whether the wall is brick, concrete or a partition, as each needs a different fixing.'],
      ['Why does my TV have sound but no picture?', 'The backlight has often failed. Shine a torch on the screen in a dark room: if you can faintly see the picture, the panel is working and the backlight needs repair.'],
      ['Why are there lines on my TV screen?', 'Vertical or horizontal lines come from a loose ribbon cable, a board fault or the panel itself. Only the first two are usually economical to repair.'],
    ],
    shortKeywords: ['tv repair', 'led tv repair', 'tv repair near me'],
    longKeywords: ['led tv repair in {place}', 'smart tv repair in {place}', 'tv display problem repair {place}', 'tv wall mounting service {place}', 'tv mechanic near me in {place}'],
  },
  {
    match: /microwave|oven/i,
    heading: 'Microwave & Oven Repair',
    repair: 'microwave repair',
    repairTitle: 'Microwave Repair',
    item: 'microwave',
    about: 'A microwave can hold high voltage even when unplugged, so repairs should be left to a trained technician. We repair solo, grill and convection models of all major brands.',
    problems: [
      ['Not heating', 'a failed magnetron, diode or capacitor'],
      ['Sparking inside', 'a damaged waveguide cover or chipped paint'],
      ['Turntable not rotating', 'a worn motor or coupler'],
      ['Buttons not responding', 'a faulty touch panel or control board'],
      ['Stops after a few seconds', 'a door switch or cooling fan fault'],
      ['Door not closing properly', 'a worn latch or hinge'],
      ['Loud humming', 'a magnetron or high-voltage diode fault'],
    ],
    work: ['Magnetron and high-voltage check', 'Touch panel and control board repair', 'Turntable motor and coupler replacement', 'Door switch and latch repair', 'Safety test after the repair'],
    tips: {
      tower: 'Built-in microwaves in modular kitchens need space around the vents. If yours sits inside a cabinet, tell us when you book, as taking it out safely needs a little more time.',
      house: 'Use a separate socket with proper earthing for the microwave. Sharing an extension board with a fridge or mixer is a common cause of tripping and burnt plugs.',
    },
    faqs: [
      ['Is it safe to use a microwave that sparks?', 'No. Switch it off and unplug it. Sparking often comes from a damaged waveguide cover or metal in the food, and carrying on can damage the magnetron.'],
      ['Why does my microwave run but not heat?', 'The light and turntable can work even when the magnetron, diode or capacitor has failed. These parts carry high voltage, so please do not open the cover yourself.'],
    ],
    localFaqs: [
      ['Do you repair convection and grill microwaves in {place}?', 'Yes, along with solo and built-in models. Tell us if yours is fitted inside a cabinet, so there is time to take it out safely.'],
      ['Why is my microwave not heating food?', 'If the light and turntable work, the fault is usually in the magnetron, high-voltage diode or capacitor, or in a door switch. All of these need a trained technician.'],
      ['Can a microwave touch panel be replaced?', 'Often, yes, if the part is still made for your model. We check availability and the price before you decide.'],
      ['Is an old microwave worth repairing?', 'Door switch, turntable and fuse faults usually are. If the magnetron has failed on an old basic model, compare our estimate with the price of a new one.'],
    ],
    shortKeywords: ['microwave repair', 'oven repair', 'microwave repair near me'],
    longKeywords: ['microwave oven repair in {place}', 'microwave not heating repair {place}', 'convection microwave repair {place}', 'microwave technician near me in {place}'],
  },
  {
    match: /geyser|water heater/i,
    heading: 'Geyser Repair & Service',
    repair: 'geyser repair',
    repairTitle: 'Geyser Repair',
    item: 'geyser',
    about: 'A leaking or tripping geyser is a safety risk as well as an inconvenience. We repair, service and install instant and storage geysers of all major brands.',
    problems: [
      ['No hot water', 'a burnt heating element or a failed thermostat'],
      ['Water leakage', 'a corroded tank, a worn gasket or a loose fitting'],
      ['Tripping the MCB', 'a short in the element or the wiring'],
      ['Slow heating', 'hard-water scale on the element'],
      ['Water too hot', 'a thermostat that no longer cuts off'],
      ['Rusty or smelly water', 'a worn anode rod or a scaled tank'],
      ['Knocking noise', 'scale moving inside the tank'],
    ],
    work: ['Element and thermostat replacement', 'Descaling and tank cleaning', 'Leak and pressure valve repair', 'Wiring and earthing check', 'Installation and uninstallation'],
    tips: {
      tower: 'High-rise buildings often have higher water pressure from the overhead supply. Check that the geyser is rated for it and that its safety valve works, since pressure is a common cause of leaks.',
      house: 'Hard water leaves scale on the element, which slows heating and raises the power bill. Descaling once a year, ideally before winter, helps the geyser last longer.',
    },
    faqs: [
      ['Is it safe to use a leaking geyser?', 'No. Switch it off at the MCB and close its water inlet. Water near live wiring can cause an electric shock, so wait for a technician before using it again.'],
      ['How often should a geyser be serviced?', 'Once a year is enough for most homes, ideally before winter. With hard water, descaling may be needed sooner.'],
    ],
    localFaqs: [
      ['Can you install a geyser in {place}?', 'Yes. We install and remove instant and storage geysers. Keep the inlet and outlet points, a proper earthing connection and a suitable switch ready.'],
      ['Why is my geyser not heating water?', 'The heating element or thermostat has usually failed. If the indicator light is off as well, check the MCB once, and do not keep resetting it if it trips again.'],
      ['Why is water leaking from my geyser?', 'A loose fitting, worn gasket or faulty pressure valve can be repaired. If the inner tank has rusted through, replacing the geyser is safer.'],
      ['Do you descale geysers in {place}?', 'Yes. We remove scale from the tank and element, and check the anode rod, thermostat and safety valve at the same time.'],
    ],
    shortKeywords: ['geyser repair', 'geyser service', 'geyser repair near me'],
    longKeywords: ['geyser repair in {place}', 'geyser installation in {place}', 'geyser not heating repair {place}', 'geyser water leakage repair {place}', 'geyser technician near me in {place}'],
  },
  {
    match: /chimney/i,
    heading: 'Chimney Repair & Cleaning',
    repair: 'chimney repair',
    repairTitle: 'Chimney Repair',
    item: 'chimney',
    about: 'Oil builds up quickly in a kitchen chimney and cuts its suction. We deep clean, repair and install filter, filterless and auto-clean chimneys of all major brands.',
    problems: [
      ['Low suction', 'greasy filters or a blocked duct'],
      ['Loud motor noise', 'grease on the blower or worn bearings'],
      ['Oil dripping', 'a full oil collector or saturated filters'],
      ['Auto-clean not working', 'a heating element or control board fault'],
      ['Lights not working', 'a failed lamp, switch or wire'],
      ['Buttons or sensor not responding', 'grease on the panel or a board fault'],
      ['Smoke coming back into the kitchen', 'a duct that is too long, bent or blocked'],
    ],
    work: ['Taking apart and deep cleaning the chimney', 'Filter cleaning or replacement', 'Motor and blower repair', 'Switch, sensor and light repair', 'Suction test after the service'],
    tips: {
      tower: 'Many apartments send the chimney duct into a shared shaft or through a window panel. If suction stays low even after cleaning, the duct route is the next thing to check.',
      house: 'A duct that opens straight outside should have a cowl or mesh. It keeps out rain, dust and birds, which are common reasons for blocked ducts in independent homes.',
    },
    faqs: [
      ['How often should a kitchen chimney be cleaned?', 'Every three to six months suits most homes that fry or use a lot of spices. Baffle filters can be washed at home more often, between deep cleans.'],
      ['Does an auto-clean chimney need servicing?', 'Yes. Auto-clean melts oil off the blower but does not clean the duct, panel or oil tray, so a yearly deep clean is still useful.'],
    ],
    localFaqs: [
      ['Do you deep clean kitchen chimneys in {place}?', 'Yes. We take out the filters and blower parts that can be removed, clear the oil and grease, and test the suction after fitting everything back.'],
      ['Can you install a chimney in {place}?', 'Yes. Tell us the chimney size, the height above the stove and where the duct will go out. A short, straight duct gives the best suction.'],
      ['Why is my chimney not pulling smoke?', 'Greasy filters are the first thing to check. After that, it is usually a blocked or bent duct, a stuck flap at the outlet or a weak motor.'],
      ['Why is my auto-clean chimney dripping oil?', 'The oil collector may be full, or the grease did not melt fully. Empty the tray first. If it keeps dripping, the heating element needs a check.'],
    ],
    shortKeywords: ['chimney repair', 'chimney cleaning', 'chimney service near me'],
    longKeywords: ['kitchen chimney cleaning in {place}', 'chimney repair in {place}', 'chimney installation service {place}', 'auto clean chimney repair {place}', 'chimney deep cleaning near me in {place}'],
  },
  {
    match: /\bro\b|water purifier/i,
    heading: 'RO Repair & Service',
    repair: 'RO repair',
    repairTitle: 'RO Repair',
    item: 'RO purifier',
    about: 'Filters and membranes wear out with use, and water quality drops with them. We service, repair and install RO water purifiers of all major brands.',
    problems: [
      ['Slow water flow', 'clogged filters or a worn membrane'],
      ['Bad taste or smell', 'filters that are due for a change'],
      ['Water leakage', 'a loose pipe or a cracked filter housing'],
      ['Purifier not starting', 'a failed adapter, pump or float switch'],
      ['Water keeps draining', 'a worn flow restrictor or solenoid valve'],
      ['Tank not filling', 'low inlet pressure or a weak pump'],
      ['Filter alarm keeps beeping', 'filters past their due date'],
    ],
    work: ['Filter and membrane replacement', 'TDS check before and after the service', 'Pump, adapter and valve repair', 'Leak repair and tank cleaning', 'Installation and uninstallation'],
    tips: {
      tower: 'In a society the supply may mix municipal and borewell water, so TDS can change through the year. A TDS check at each service shows whether the membrane is still doing its job.',
      house: 'Homes on borewell water usually have harder water, which wears out the membrane faster. A sediment pre-filter costs little and protects the purifier.',
    },
    faqs: [
      ['How often should RO filters be changed?', 'Sediment and carbon filters usually last six to twelve months, and the membrane one to two years. Hard water and heavy use shorten this.'],
      ['Why does my RO waste so much water?', 'Some reject water is normal. If it never stops draining, the flow restrictor or solenoid valve may be worn, and replacing it usually solves the problem.'],
    ],
    localFaqs: [
      ['Do you change RO filters and membranes in {place}?', 'Yes. We check the TDS and water flow first, and replace only the filters that are due. You see the price of each part before it is changed.'],
      ['Can you install or shift an RO purifier in {place}?', 'Yes. We fix it to the wall, connect the inlet and drain, and check for leaks. Keep a tap point and a power socket close by.'],
      ['Why is my RO water flow so slow?', 'Clogged sediment and carbon filters are the most common reason. A worn membrane, a weak pump or low inlet pressure can also slow it down.'],
      ['What TDS should RO water have?', 'Many homes set it somewhere between 50 and 150. If the reading climbs well above what it was after the last service, the membrane may be worn.'],
    ],
    shortKeywords: ['ro repair', 'ro service', 'ro service near me'],
    longKeywords: ['ro water purifier repair in {place}', 'ro filter change in {place}', 'ro installation service {place}', 'ro membrane replacement {place}', 'ro technician near me in {place}'],
  },
];

// Every service with a text: Home Appliance, Home Cleaning and Pest Control.
export const ALL_COPY: ServiceCopy[] = [...SERVICE_COPY, ...HOME_SERVICE_COPY];

export const copyFor = (serviceName: string) => ALL_COPY.find((copy) => copy.match.test(serviceName));
