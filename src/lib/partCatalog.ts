import { Types } from 'mongoose';
import { MasterModel } from '../modules/config/master.model';
import { ConflictError } from './errors';

/**
 * Parts / products a technician or vendor uses on a job are priced by the
 * office, never typed in the field. The price lives on the PART master
 * (Admin → Masters → Part, `meta.price`). Until the office sets real costs,
 * every part bills at ₹1 so nothing is ever free-typed.
 */
export const DEFAULT_PART_PRICE = 1;

export function partPriceOf(meta: Record<string, unknown> | undefined): number {
  const value = Number(meta?.price);
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : DEFAULT_PART_PRICE;
}

export interface CatalogPart { _id: string; label: string; price: number; unit?: string }

export async function listPartCatalog(): Promise<CatalogPart[]> {
  const rows = await MasterModel.find({ masterType: 'PART', active: true }).sort({ sortOrder: 1, label: 1 }).lean();
  return rows.map(r => ({
    _id: r._id.toString(),
    label: r.label,
    price: partPriceOf(r.meta),
    unit: typeof r.meta?.unit === 'string' ? (r.meta.unit as string) : undefined,
  }));
}

/** Fixed/hourly bookings carry an agreed all-in price: no parts on top. */
export function partsAllowedFor(job: { bookingPrice?: { mode?: string } | null } | null | undefined): boolean {
  return !job?.bookingPrice || job.bookingPrice.mode === 'ESTIMATE';
}

export function assertPartsAllowed(job: { bookingPrice?: { mode?: string } | null } | null | undefined): void {
  if (!partsAllowedFor(job)) throw new ConflictError('This is a fixed-price booking. Parts cannot be added to it.', 'PARTS_NOT_ALLOWED');
}

/**
 * Replace field-entered name/price with the catalog's. Every line must point
 * at an active PART master; the quantity is the only thing the field decides.
 */
export async function priceFromCatalog<T extends { partId?: unknown; name?: string; description?: string; qty: number; unitPrice?: number }>(lines: T[]): Promise<(T & { partId: Types.ObjectId; unitPrice: number })[]> {
  const ids = [...new Set(lines.map(l => String(l.partId ?? '')))];
  if (ids.some(id => !Types.ObjectId.isValid(id))) throw new ConflictError('Pick each part from the parts list', 'PART_NOT_IN_CATALOG');
  const masters = await MasterModel.find({ _id: { $in: ids }, masterType: 'PART', active: true }).lean();
  const byId = new Map(masters.map(m => [m._id.toString(), m]));
  return lines.map(line => {
    const master = byId.get(String(line.partId));
    if (!master) throw new ConflictError('A part is no longer in the parts list. Refresh and pick again.', 'PART_NOT_IN_CATALOG');
    const priced = { ...line, partId: master._id as Types.ObjectId, unitPrice: partPriceOf(master.meta) };
    if ('name' in line || line.description === undefined) (priced as { name?: string }).name = master.label;
    if (line.description !== undefined) (priced as { description?: string }).description = master.label;
    return priced;
  });
}
