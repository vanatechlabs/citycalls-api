import { warrantyCorrections } from './correctWarranty';

describe('warrantyCorrections', () => {
  it('makes the service warranty 90 days, once, and returns only what changed', () => {
    const changes = warrantyCorrections({
      name: 'Geyser Repair',
      createdAt: new Date(),
      content: '<p>With a <span>30-day warranty</span>.</p><b>30-day post-service warranty</b>',
      features: [{ title: 'Same Day', subtitle: 'Service' }, { title: '30-Day', subtitle: 'Warranty' }],
    });
    expect(changes).toEqual({
      content: '<p>With a <span>90-day warranty</span>.</p><b>90-day post-service warranty</b>',
      features: [{ title: 'Same Day', subtitle: 'Service' }, { title: '90-Day', subtitle: 'Warranty' }],
    });
    expect(warrantyCorrections(changes)).toEqual({});
  });

  it('leaves other periods alone', () => {
    const text = 'Refunds take 30 days. The warranty is 3 months. Repeat every 30 days for best results. Up to 5-year warranty, 130-day warranty.';
    expect(warrantyCorrections({ text, features: [{ title: '3-Month', subtitle: 'Warranty' }, { title: '30-Day', subtitle: 'Refund' }] })).toEqual({});
  });
});
