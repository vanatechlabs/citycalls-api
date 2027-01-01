import { bulkDeleteCustomersSchema, originCountsQuerySchema } from './customerProfile.routes';
import { parseBookingKeys } from './requestDelete.service';

describe('All Customer List / All Bookings bulk delete', () => {
  it('splits booking keys into jobs and calls, skipping anything else', () => {
    const job = 'a'.repeat(24);
    const call = 'b'.repeat(24);
    const { jobs, calls } = parseBookingKeys([`job:${job}`, `registration:${call}`, 'job:nope', `customer:${job}`]);
    expect(jobs.map(String)).toEqual([job]);
    expect(calls.map(String)).toEqual([call]);
  });

  it('takes CityCalls IDs only, up to 500', () => {
    expect(bulkDeleteCustomersSchema.safeParse({ codes: ['CC-000080', 'cc-000003'] }).success).toBe(true);
    expect(bulkDeleteCustomersSchema.safeParse({ codes: ['9818603365'] }).success).toBe(false);
    expect(bulkDeleteCustomersSchema.safeParse({ codes: [] }).success).toBe(false);
    expect(bulkDeleteCustomersSchema.safeParse({ codes: Array.from({ length: 501 }, (_, i) => `CC-${String(i).padStart(6, '0')}`) }).success).toBe(false);
  });

  it('takes the brand and channel filters for the counts', () => {
    expect(originCountsQuerySchema.parse({ q: 'x', website: 'HIGLOW', source: 'MOBILE_APP' })).toMatchObject({ website: 'HIGLOW', source: 'MOBILE_APP' });
    expect(originCountsQuerySchema.safeParse({ source: 'PHONE' }).success).toBe(false);
  });
});
