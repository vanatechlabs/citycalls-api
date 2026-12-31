// First list of the Skill Master, made once by the migration. After that the
// office owns it: nothing here overwrites what they changed.
// `aliases` are the words older app versions and old records used for the same
// skill, so free text like "AC repair" still finds it.
export interface StarterSkill {
  key: string;
  label: string;
  businessCategories: string[];
  aliases?: string[];
}

const group = (businessCategory: string, items: [string, string, string[]?][]): StarterSkill[] =>
  items.map(([key, label, aliases]) => ({ key, label, businessCategories: [businessCategory], ...(aliases ? { aliases } : {}) }));

export const STARTER_SKILLS: StarterSkill[] = [
  ...group('HIGLOW', [
    ['HAIRCUT_STYLING', 'Haircut & Styling', ['Haircut', 'Hair styling', 'Salon at home', 'Salon', 'Beautician']],
    ['HAIR_COLOUR_TREATMENT', 'Hair Colour & Treatments', ['Hair color', 'Hair spa', 'Keratin']],
    ['FACIAL_SKIN_CARE', 'Facial & Skin Care', ['Facial', 'Cleanup']],
    ['WAXING_THREADING', 'Waxing & Threading', ['Waxing', 'Threading']],
    ['MANICURE_PEDICURE', 'Manicure & Pedicure', ['Manicure', 'Pedicure']],
    ['MAKEUP_BRIDAL', 'Makeup & Bridal', ['Makeup', 'Bridal makeup', 'Party makeup']],
    ['SPA_MASSAGE', 'Spa & Massage', ['Massage', 'Spa', 'Head massage']],
    ['MENS_GROOMING', "Men's Grooming", ['Shaving', 'Beard trim', 'Barber']],
  ]),
  ...group('CLAPPRO', [
    ['HOUSE_HELP', 'House Help (Dusting & Mopping)', ['House help', 'Maid', 'Dusting', 'Mopping', 'House cleaning', 'Housekeeping']],
    ['DISHWASHING', 'Dishwashing', ['Utensil cleaning', 'Dishes']],
    ['MEAL_PREP_COOKING', 'Meal Prep & Cooking', ['Cooking', 'Cook', 'Meal prep']],
    ['LAUNDRY_IRONING', 'Laundry & Ironing', ['Laundry', 'Ironing']],
  ]),
  ...group('HOME_APPLIANCES', [
    ['AC_SERVICE_REPAIR', 'AC Service & Repair', ['AC repair', 'AC', 'AC service', 'AC technician', 'Air conditioner']],
    ['AC_INSTALLATION', 'AC Installation & Uninstallation', ['AC installation']],
    ['REFRIGERATOR_REPAIR', 'Refrigerator Repair', ['Refrigerator', 'Fridge', 'Fridge repair']],
    ['WASHING_MACHINE_REPAIR', 'Washing Machine Repair', ['Washing machine']],
    ['MICROWAVE_OVEN_REPAIR', 'Microwave & Oven Repair', ['Microwave', 'Oven', 'Microwave repair']],
    ['WATER_PURIFIER_SERVICE', 'RO / Water Purifier Service', ['RO / water purifier', 'RO', 'Water purifier', 'RO repair', 'RO service']],
    ['GEYSER_REPAIR', 'Geyser Repair & Installation', ['Geyser', 'Water heater', 'Geyser repair']],
    ['CHIMNEY_HOB_SERVICE', 'Chimney & Hob Service', ['Chimney', 'Chimney repair', 'Chimney cleaning', 'Hob']],
    ['TV_REPAIR', 'TV Repair & Installation', ['TV', 'Television', 'LED TV']],
    ['GENERAL_APPLIANCE_REPAIR', 'Other Appliance Repair', ['Appliance repair', 'Home appliances', 'Appliances']],
  ]),
  ...group('PEST_CONTROL', [
    ['GENERAL_PEST_CONTROL', 'General Pest Control (Cockroach & Ants)', ['Pest control', 'Cockroach control']],
    ['TERMITE_TREATMENT', 'Termite Treatment', ['Termite', 'Termite control']],
    ['BED_BUG_TREATMENT', 'Bed Bug Treatment', ['Bed bug', 'Bed bugs']],
    ['MOSQUITO_CONTROL', 'Mosquito Control', ['Mosquito']],
    ['RODENT_CONTROL', 'Rodent Control', ['Rat control', 'Rodent']],
  ]),
  ...group('HOME_CLEANING', [
    ['HOME_DEEP_CLEANING', 'Full Home Deep Cleaning', ['Cleaning', 'Home cleaning', 'Deep cleaning']],
    ['BATHROOM_CLEANING', 'Bathroom Cleaning', ['Bathroom', 'Toilet cleaning']],
    ['KITCHEN_CLEANING', 'Kitchen Cleaning', ['Kitchen']],
    ['SOFA_CARPET_CLEANING', 'Sofa, Carpet & Mattress Cleaning', ['Sofa cleaning', 'Carpet cleaning', 'Mattress cleaning']],
    ['WATER_TANK_CLEANING', 'Water Tank Cleaning', ['Tank cleaning']],
  ]),
  ...group('HOME_REPAIR', [
    ['ELECTRICAL_WORK', 'Electrical Work', ['Electrical', 'Electrician', 'Wiring']],
    ['PLUMBING', 'Plumbing', ['Plumber', 'Plumbing work']],
    ['CARPENTRY', 'Carpentry', ['Carpenter', 'Furniture repair']],
    ['PAINTING', 'Painting', ['Painter', 'Wall painting']],
    ['WATERPROOFING', 'Waterproofing', ['Seepage repair']],
    ['CCTV_SECURITY_INSTALLATION', 'CCTV & Security Installation', ['CCTV', 'CCTV installation']],
    ['WALL_PANEL_FALSE_CEILING', 'Wall Panels & False Ceiling', ['Wall panels', 'False ceiling']],
    ['PACKING_MOVING', 'Packing & Moving', ['Packers and movers', 'Packers & movers']],
    ['VEHICLE_CLEANING', 'Car & Bike Cleaning', ['Car cleaning', 'Car wash', 'Bike cleaning']],
  ]),
];
