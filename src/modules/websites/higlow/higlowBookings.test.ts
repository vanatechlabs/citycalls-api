import { HIGLOW_CATEGORIES, HIGLOW_SERVICES, publicHiGlowCatalog } from './higlowCatalog';
import { createHiGlowBookingSchema, istDateString } from './higlowBookings.validation';
import { HIGLOW_SALON, quoteHiGlowBooking, toHiGlowRegistration } from './higlowBookings.service';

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

describe('HiGlow catalog', () => {
  it('has unique slugs and names, a real price and a known category for every service', () => {
    expect(new Set(HIGLOW_SERVICES.map((s) => s.slug)).size).toBe(HIGLOW_SERVICES.length);
    expect(new Set(HIGLOW_SERVICES.map((s) => s.name)).size).toBe(HIGLOW_SERVICES.length);
    const categories = new Set(HIGLOW_CATEGORIES.map((c) => c.slug));
    for (const service of HIGLOW_SERVICES) {
      expect(categories.has(service.category)).toBe(true);
      expect(Number.isInteger(service.price) && service.price >= 1).toBe(true);
    }
  });

  it('lists every service under its category', () => {
    const listed = publicHiGlowCatalog().flatMap((c) => c.services);
    expect(listed).toHaveLength(HIGLOW_SERVICES.length);
  });
});

describe('HiGlow booking', () => {
  it('prices a booking from the menu, not the website', () => {
    const quote = quoteHiGlowBooking('gold-facial');
    expect(quote).toMatchObject({ serviceName: 'Gold Facial', categoryName: 'Facials & Skin Care', total: 1499 });
    expect(() => quoteHiGlowBooking('no-such-service')).toThrow();
  });

  it('accepts a salon visit without an address', () => {
    expect(createHiGlowBookingSchema.safeParse(validBooking).success).toBe(true);
  });

  it('needs an address, pincode and city for a home visit or a home-only service', () => {
    const home = createHiGlowBookingSchema.safeParse({ ...validBooking, visitType: 'HOME' });
    expect(home.success).toBe(false);
    const fields = home.success ? [] : home.error.issues.map((i) => i.path[0]);
    expect(fields).toEqual(expect.arrayContaining(['address', 'pincode', 'city']));

    expect(createHiGlowBookingSchema.safeParse({ ...validBooking, serviceSlug: 'womens-salon-at-home' }).success).toBe(false);
    expect(createHiGlowBookingSchema.safeParse({
      ...validBooking, visitType: 'HOME', address: 'B-12, Shipra Suncity', pincode: '201014', city: 'Ghaziabad',
    }).success).toBe(true);
  });

  it('rejects unknown services, slots, past dates and extra fields', () => {
    expect(createHiGlowBookingSchema.safeParse({ ...validBooking, serviceSlug: 'nope' }).success).toBe(false);
    expect(createHiGlowBookingSchema.safeParse({ ...validBooking, timeSlot: '11:00 PM' }).success).toBe(false);
    expect(createHiGlowBookingSchema.safeParse({ ...validBooking, preferredDate: '2020-01-01' }).success).toBe(false);
    expect(createHiGlowBookingSchema.safeParse({ ...validBooking, price: 1 }).success).toBe(false);
  });

  it('makes a salon visit call at the salon address and a home visit at the customer', () => {
    const quote = quoteHiGlowBooking('gold-facial');
    const payment = { mode: 'AFTER_SERVICE' as const, status: 'TO_COLLECT' as const, subtotal: 1499, discount: 0, amount: 1499 };
    const salon = toHiGlowRegistration(createHiGlowBookingSchema.parse(validBooking), quote, payment);
    expect(salon).toMatchObject({ address: HIGLOW_SALON.address, pincode: HIGLOW_SALON.pincode, issues: ['At HiGlow salon'] });

    const home = toHiGlowRegistration(
      createHiGlowBookingSchema.parse({ ...validBooking, visitType: 'HOME', address: 'C-4, Mayur Vihar', pincode: '110091', city: 'Delhi' }),
      quote,
      payment
    );
    expect(home).toMatchObject({ address: 'C-4, Mayur Vihar', pincode: '110091', city: 'Delhi', state: 'Delhi', issues: ['At home'] });
  });
});
