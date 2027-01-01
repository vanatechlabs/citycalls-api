import { REGISTRATION_TRANSITIONS, takesSpareParts } from './registration.model';
import { CUSTOMER_STATUSES, CUSTOMER_STATUS_MOVES } from '../customer-profiles/customerProfile.service';

describe('Call status rules (All Customer List / Service Call Section)', () => {
  it('lets a New call be closed straight away', () => {
    expect(REGISTRATION_TRANSITIONS.NEW).toEqual(expect.arrayContaining(['ACTIVE', 'PENDING', 'CLOSED', 'CANCELLED']));
  });

  it('keeps Pending Parts for Home Appliance calls only', () => {
    for (const category of ['Home Appliance', 'HOME APPLIANCE', 'home appliances']) expect(takesSpareParts(category)).toBe(true);
    for (const category of ['HiGlow', 'Help Now', 'Home Cleaning', 'Pest Control', '', undefined, null]) expect(takesSpareParts(category)).toBe(false);
  });

  it('names enquiry-only customers apart from calls', () => {
    expect(CUSTOMER_STATUSES).toEqual(expect.arrayContaining(['ENQUIRY_OPEN', 'ENQUIRY_CLOSED']));
    expect(CUSTOMER_STATUS_MOVES).toContain('ENQUIRY_CLOSED');
    expect(CUSTOMER_STATUS_MOVES).not.toContain('ENQUIRY_OPEN');
  });
});
