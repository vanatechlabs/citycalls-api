import { bodyCorrections, movedPath } from './correctBody';

const published = new Set(['/', '/ac-repair-service-in-noida', '/chimney-repair-services-in-noida', '/services/ac-repair-in-delhi-ncr']);

describe('bodyCorrections', () => {
  it('leaves good text, links and schema alone', () => {
    const page = {
      slug: 'ac-repair-service-in-noida',
      content: '<p>Book at <a href="https://citycalls.in/">citycalls.in</a>, <a href="/chimney-repair-services-in-noida">chimney</a> or <a href="tel:+917428808884">call</a>.</p>',
      schemaMarkup: '{"@type":"Product","url":"https://citycalls.in/ac-repair-service-in-noida#product","offers":{"price":"299"}}',
    };
    expect(bodyCorrections(page, published)).toEqual({});
    expect(bodyCorrections({ slug: 'x' }, published)).toEqual({});
  });

  it('corrects links that do not open, once', () => {
    const slug = 'kitchen-cleaning-in-noida';
    const content = '<a href="/chimney-repair-in-noida">a</a><a href="CityCalls.in">b</a><a href="https://www.citycalls.in/">c</a><a href="https://citycalls.in/services/ac-service">d</a>';
    const changes = bodyCorrections({ slug, content }, published);
    expect(changes).toEqual({
      content: '<a href="/chimney-repair-services-in-noida">a</a><a href="https://citycalls.in/">b</a><a href="https://citycalls.in/">c</a><a href="https://citycalls.in/services/ac-repair-in-delhi-ncr">d</a>',
    });
    expect(bodyCorrections({ slug, ...changes }, published)).toEqual({});
  });

  it('never links to a page that is not published, nor away from one that is', () => {
    expect(movedPath('/tv-repair-in-noida', published)).toBe('/tv-repair-in-noida');
    expect(movedPath('/ac-repair-in-noida', new Set([...published, '/ac-repair-in-noida']))).toBe('/ac-repair-in-noida');
    expect(movedPath('/ac-repair-in-noida/sector-62', published)).toBe('/ac-repair-in-noida/sector-62');
  });

  it.each([
    ['{"name":"AC","aggregateRating":{"ratingValue":"4.8"},"offers":{"price":"1"}}', { name: 'AC', offers: { price: '1' } }],
    ['{"offers":{"price":"1"},\n "aggregateRating": {\n "ratingValue": "4.5"\n }\n}', { offers: { price: '1' } }],
    ['{"aggregateRating":{"ratingValue":"4.8"},"name":"AC"}', { name: 'AC' }],
  ])('removes a rating the page does not show, keeping valid JSON', (schemaMarkup, expected) => {
    expect(JSON.parse(bodyCorrections({ slug: 'x', schemaMarkup }, published).schemaMarkup as string)).toEqual(expected);
  });

  it("puts the page's real address in its schema and drops another page's schema", () => {
    const schemaMarkup = '{"@id":"https://citycalls.in/ac-repair-in-noida#service","url":"https://citycalls.in/ac-repair-in-noida"}';
    expect(bodyCorrections({ slug: 'ac-repair-service-in-noida', schemaMarkup }, published).schemaMarkup).toBe(schemaMarkup.replaceAll('ac-repair-in-noida', 'ac-repair-service-in-noida'));
    const copied = '{"@id":"https://citycalls.in/home-deep-cleaning-in-ghaziabad#service"}';
    expect(bodyCorrections({ slug: 'kitchen-cleaning-services-in-ghaziabad', schemaMarkup: copied }, published)).toEqual({ schemaMarkup: '' });
    expect(bodyCorrections({ slug: 'home-deep-cleaning-in-ghaziabad', schemaMarkup: copied }, published)).toEqual({});
  });
});
