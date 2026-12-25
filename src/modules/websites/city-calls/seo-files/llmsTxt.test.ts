import { formatLlmsTxt } from './llmsTxt';

const data = {
  contact: { phone: '+91 74288 08884', email: 'support@citycalls.in', helpHours: 'Mon - Sun: 8:00 AM - 8:00 PM', addresses: ['Sector 63, Noida'] },
  menus: [
    { name: 'HOME APPLIANCE', services: [{ title: 'AC Service', path: '/services/ac-repair-in-delhi-ncr', about: 'Repair and\n gas refill' }] },
    { name: 'Pest Control', services: [{ title: 'Termite Control', path: '/services/termite-control' }] },
  ],
  cities: [
    { name: 'Noida', pages: [{ title: 'AC Service in Noida', path: '/ac-service-in-noida' }], areas: ['Sector 2', 'Sector 10'], areaPage: '/ac-service-in-noida/sector-2' },
    { name: 'Meerut', pages: [{ title: 'AC Service in Meerut', path: '/ac-service-in-meerut' }], areas: [] },
  ],
  blogs: [],
};

describe('llms.txt', () => {
  const text = formatLlmsTxt(data);

  it('opens with the name and a summary, as llmstxt.org asks', () => {
    expect(text.startsWith('# CityCalls\n\n> CityCalls ')).toBe(true);
    expect(text).toContain('home appliance and pest control services. Cities covered: Noida and Meerut.');
  });

  it('links each service at its current address', () => {
    expect(text).toContain('## Home Appliance services\n\n- [AC Service](https://citycalls.in/services/ac-repair-in-delhi-ncr): Repair and gas refill\n');
    expect(text).toContain('- [Termite Control](https://citycalls.in/services/termite-control)\n');
  });

  it('lists the areas of a city that has them, and skips what is empty', () => {
    expect(text).toContain('Areas covered in Noida (2): Sector 2, Sector 10.');
    expect(text).toContain('e.g. https://citycalls.in/ac-service-in-noida/sector-2');
    expect(text).not.toContain('Areas covered in Meerut');
    expect(text).not.toContain('## Guides');
    expect(text).not.toMatch(/undefined|null|\n{3}/);
  });
});
