import { addressPoint, distanceMeters } from './geoDistance';

describe('geoDistance', () => {
  it('measures short distances in metres', () => {
    const d = distanceMeters({ lat: 28.6, lng: 77.2 }, { lat: 28.6018, lng: 77.2 });
    expect(d).toBeGreaterThan(190);
    expect(d).toBeLessThan(210);
  });
  it('prefers the map pin, falls back to the landmark text, rejects junk', () => {
    expect(addressPoint({ geo: { lat: 28.1, lng: 77.1 }, landmark: 'Map: 1, 2' })).toEqual({ lat: 28.1, lng: 77.1 });
    expect(addressPoint({ landmark: 'Near park. Map: 28.61234, 77.20901' })).toEqual({ lat: 28.61234, lng: 77.20901 });
    expect(addressPoint({ landmark: 'Near park' })).toBeUndefined();
    expect(addressPoint({ geo: { lat: 0, lng: 0 } })).toBeUndefined();
  });
});
