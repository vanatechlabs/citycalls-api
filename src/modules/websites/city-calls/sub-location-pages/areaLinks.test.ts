import { unlinkMissingAreas } from './areaLinks';

const html = '<p>Near <a href="/ac-in-noida/beta-1">Beta 1</a>, <a href="https://citycalls.in/ac-in-noida/beta-2" rel="x">Beta 2</a> and <a href="/ac-in-noida">Noida</a>.</p>';

describe('unlinkMissingAreas', () => {
  it('keeps the text but drops the link of an area without a published page', () => {
    expect(unlinkMissingAreas(html, 'ac-in-noida', ['beta-1'])).toBe('<p>Near <a href="/ac-in-noida/beta-1">Beta 1</a>, Beta 2 and <a href="/ac-in-noida">Noida</a>.</p>');
  });
  it('leaves other links alone', () => {
    expect(unlinkMissingAreas(html, 'tv-in-noida', [])).toBe(html);
  });
});
