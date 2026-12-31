import { indiaMoment, sameLabel, slotLabel, slotsFromHours, slotSpan, timesFromLabel, toIndiaDay, weekdayOf, windowFromLabel } from './slotTime';

describe('slot times', () => {
  it('writes the label the slot list has always used', () => {
    expect(slotLabel({ startTime: '08:00', endTime: '10:00' })).toBe('08:00 AM - 10:00 AM');
    expect(slotLabel({ startTime: '12:00', endTime: '14:30' })).toBe('12:00 PM - 02:30 PM');
    expect(slotLabel({ startTime: '00:15', endTime: '01:00' })).toBe('12:15 AM - 01:00 AM');
  });

  it('reads labels back, however they were typed', () => {
    expect(timesFromLabel('10:00 AM - 12:00 PM')).toEqual({ startTime: '10:00', endTime: '12:00' });
    expect(timesFromLabel('9 – 11 am')).toEqual({ startTime: '09:00', endTime: '11:00' });
    expect(timesFromLabel('07:00 PM to 09:00 PM')).toEqual({ startTime: '19:00', endTime: '21:00' });
    expect(timesFromLabel('Morning')).toBeNull();
    expect(timesFromLabel('05:00 PM - 03:00 PM')).toBeNull();
    expect(windowFromLabel('01:30 PM')).toEqual({ start: 13 * 60 + 30 });
    expect(windowFromLabel('25:00 PM')).toBeNull();
    expect(sameLabel('10:00 am – 12:00  PM')).toBe(sameLabel('10:00 AM - 12:00 PM'));
  });

  it('cuts windows from opening hours and drops a leftover that is too short', () => {
    expect(slotsFromHours('10:00', '15:30', 120).map((slot) => slot.label)).toEqual(['10:00 AM – 12:00 PM', '12:00 PM – 2:00 PM', '2:00 PM – 3:30 PM']);
    expect(slotsFromHours('10:00', '14:30', 120)).toHaveLength(2);
  });

  // The server runs in UTC: at 00:30 in India it is still yesterday there.
  it('uses the India day and clock whatever the server timezone is', () => {
    expect(toIndiaDay(new Date('2027-01-05T19:00:00Z'))).toBe('2027-01-06');
    expect(toIndiaDay(new Date('2027-01-05T18:29:59Z'))).toBe('2027-01-05');
    expect(toIndiaDay('2027-01-06')).toBe('2027-01-06');
    expect(weekdayOf('2027-01-06')).toBe(3);
    expect(indiaMoment('2027-01-06', '08:00').toISOString()).toBe('2027-01-06T02:30:00.000Z');
    expect(slotSpan('2027-01-06', {}).end.toISOString()).toBe('2027-01-06T18:30:00.000Z');
  });
});
