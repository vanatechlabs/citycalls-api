import DEFAULTS from './content/higlowContent.defaults.json';
import { createHiGlowBookingSchema, istDateString } from './higlowBookings.validation';
import { HIGLOW_SALON, quoteHiGlowBooking, toHiGlowRegistration } from './higlowBookings.service';

// The menu and cities come from the saved HiGlow content; here, the defaults.
jest.mock('./content/higlowContent.service', () => {
  const content = jest.requireActual('./content/higlowContent.defaults.json');
  return {
    findHiGlowService: async (slug: string) => {
      for (const category of content.catalog.categories) {
        const service = category.services.find((s: { slug: string; active: boolean }) => s.slug === slug && s.active);
        if (category.active && service) return { service, category };
      }
      return null;
    },
    getHiGlowCities: async () => content.locations.cities.map((c: { name: string }) => c.name),
  };
});

const validBooking = {
  serviceSlug: 'gold-facial',
  visitType: 'SALON',
  fullName: 'Asha Verma',
  email: 'asha@example.com',
  phone: '9876543210',
  preferredDate: istDateString(new Date()),
  timeSlot: '12:00 PM - 02:00 PM',
  paymentMode: 'ONLINE',
};

describe('HiGlow booking', () => {
  it('prices a booking from the saved menu, not the website', async () => {
    const quote = await quoteHiGlowBooking('gold-facial');
    expect(quote).toMatchObject({ serviceName: 'Gold Facial', categoryName: 'Facials & Skin Care', total: 1499 });
    await expect(quoteHiGlowBooking('no-such-service')).rejects.toThrow();
    expect((await quoteHiGlowBooking('womens-salon-at-home')).atHome).toBe(true);
  });

  it('accepts a salon visit without an address', () => {
    expect(createHiGlowBookingSchema.safeParse(validBooking).success).toBe(true);
  });

  it('needs an address, pincode and city for a home visit', () => {
    const home = createHiGlowBookingSchema.safeParse({ ...validBooking, visitType: 'HOME' });
    expect(home.success).toBe(false);
    const fields = home.success ? [] : home.error.issues.map((i) => i.path[0]);
    expect(fields).toEqual(expect.arrayContaining(['address', 'pincode', 'city']));
    expect(createHiGlowBookingSchema.safeParse({
      ...validBooking, visitType: 'HOME', address: 'B-12, Shipra Suncity', pincode: '201014', city: 'Ghaziabad',
    }).success).toBe(true);
  });

  it('rejects bad slugs, slots, past dates and extra fields', () => {
    expect(createHiGlowBookingSchema.safeParse({ ...validBooking, serviceSlug: 'Not A Slug' }).success).toBe(false);
    expect(createHiGlowBookingSchema.safeParse({ ...validBooking, timeSlot: '11:00 PM' }).success).toBe(false);
    expect(createHiGlowBookingSchema.safeParse({ ...validBooking, preferredDate: '2020-01-01' }).success).toBe(false);
    expect(createHiGlowBookingSchema.safeParse({ ...validBooking, price: 1 }).success).toBe(false);
  });

  it('accepts an exact time between 6 AM and 10 PM, still ahead if today', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-29T12:00:00+05:30'));
    try {
      const tomorrow = { ...validBooking, preferredDate: '2026-12-30' };
      for (const time of ['06:00 AM', '7:30 AM', '11:45 AM', '12:15 PM', '10:00 PM']) {
        expect(createHiGlowBookingSchema.safeParse({ ...tomorrow, timeSlot: time }).success).toBe(true);
      }
      for (const time of ['05:45 AM', '10:15 PM', '13:00 PM', '11:00', '11:60 AM', '12:00 am']) {
        expect(createHiGlowBookingSchema.safeParse({ ...tomorrow, timeSlot: time }).success).toBe(false);
      }
      const today = { ...validBooking, preferredDate: '2026-12-29' };
      expect(createHiGlowBookingSchema.safeParse({ ...today, timeSlot: '01:30 PM' }).success).toBe(true);
      const past = createHiGlowBookingSchema.safeParse({ ...today, timeSlot: '11:00 AM' });
      expect(past.success ? [] : past.error.issues.map((i) => i.message)).toEqual(['That time has already passed today — pick a later time']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('makes a salon visit call at the salon, a home visit at the customer, grouped by category', async () => {
    const quote = await quoteHiGlowBooking('gold-facial');
    const payment = { mode: 'AFTER_SERVICE' as const, status: 'TO_COLLECT' as const, subtotal: 1499, discount: 0, amount: 1499 };
    const salon = toHiGlowRegistration(createHiGlowBookingSchema.parse(validBooking), quote, payment);
    expect(salon).toMatchObject({ address: HIGLOW_SALON.address, pincode: HIGLOW_SALON.pincode, issues: ['At HiGlow salon'], serviceGroup: 'Facials & Skin Care' });

    const home = toHiGlowRegistration(
      createHiGlowBookingSchema.parse({ ...validBooking, visitType: 'HOME', address: 'C-4, Mayur Vihar', pincode: '110091', city: 'Delhi' }),
      quote,
      payment
    );
    expect(home).toMatchObject({ address: 'C-4, Mayur Vihar', pincode: '110091', city: 'Delhi', state: 'Delhi', issues: ['At home'] });

    // A home-only service is a home visit even if "salon" was sent.
    const atHome = await quoteHiGlowBooking('womens-salon-at-home');
    expect(toHiGlowRegistration(createHiGlowBookingSchema.parse({ ...validBooking, address: 'X', pincode: '201014', city: 'Noida' }), atHome, payment).issues).toEqual(['At home']);
  });

  it('ships 91 services in the default menu', () => {
    expect(DEFAULTS.catalog.categories.reduce((n, c) => n + c.services.length, 0)).toBe(91);
  });
});
