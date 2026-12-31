// India Post's public pincode service. Only six digits ever go into the
// address, so nothing a visitor types can point the server somewhere else.
const INDIA_POST_PINCODE_API = 'https://api.postalpincode.in/pincode';
/** A form is waiting for this; without an answer people type the city themselves. */
const TIMEOUT_MS = 4000;

export const isPincode = (value: string): boolean => /^[1-9]\d{5}$/.test(value);

interface IndiaPostResponse {
  Status?: string;
  PostOffice?: { Name?: string; District?: string; State?: string; Country?: string }[] | null;
}

export interface PincodeLookupResult {
  city: string;
  state: string;
  country: string;
  district: string;
  postOffices: string[];
}

/** UNKNOWN: India Post has no such pincode. DOWN: no usable answer, so nothing is known about it. */
export type PincodeAnswer = PincodeLookupResult | 'UNKNOWN' | 'DOWN';

export async function lookupPincode(pincode: string): Promise<PincodeAnswer> {
  if (!isPincode(pincode)) return 'UNKNOWN';
  try {
    const res = await fetch(`${INDIA_POST_PINCODE_API}/${pincode}`, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    if (!res.ok) return 'DOWN';
    const data = (await res.json()) as IndiaPostResponse[] | null;
    const result = Array.isArray(data) ? data[0] : undefined;
    if (!result?.Status) return 'DOWN';
    const offices = result.Status === 'Success' ? result.PostOffice ?? [] : [];
    const primary = offices[0];
    if (!primary?.District || !primary.State) return 'UNKNOWN';
    return {
      city: primary.District,
      state: primary.State,
      country: primary.Country || 'India',
      district: primary.District,
      postOffices: offices.map((po) => po.Name?.trim() ?? '').filter(Boolean),
    };
  } catch {
    return 'DOWN';
  }
}
