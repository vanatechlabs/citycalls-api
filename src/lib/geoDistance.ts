export type LatLng = { lat: number; lng: number };

const EARTH_RADIUS_M = 6371000;

/** Great-circle distance in metres (haversine). */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function valid(point: LatLng | undefined | null): point is LatLng {
  return !!point && Number.isFinite(point.lat) && Number.isFinite(point.lng)
    && Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180 && !(point.lat === 0 && point.lng === 0);
}

/**
 * Where the visit is. Prefers the booking's map pin; older customer-app
 * bookings only wrote the pin into the landmark as "Map: 28.61234, 77.20901".
 */
export function addressPoint(address?: { geo?: LatLng | null; landmark?: string | null } | null): LatLng | undefined {
  if (valid(address?.geo)) return { lat: address.geo.lat, lng: address.geo.lng };
  const match = address?.landmark?.match(/Map:\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/i);
  if (!match) return undefined;
  const point = { lat: Number(match[1]), lng: Number(match[2]) };
  return valid(point) ? point : undefined;
}
