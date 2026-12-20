import { computeDocumentTotals } from '../../lib/financialTotals';
import { MasterModel } from '../config/master.model';
import { IService, IPriceOption } from './catalog.model';
import { ConflictError } from '../../lib/errors';

export type PricingMode = 'FIXED' | 'HOURLY' | 'ESTIMATE';
export interface BookingPrice {
  mode: PricingMode;
  unitPrice: number;
  hours: number;
  helpers: number;
  /** How many units were booked: appliances for a repair, else 1. */
  quantity: number;
  /** The admin-set variant the customer picked (e.g. "2 BHK"). */
  option?: { key: string; label: string; price: number };
  /** Kept for old bookings; new quotes never add a visiting charge. */
  visitingCharge: number;
  /** Appliance repairs: the service charge per appliance (parts are billed later). */
  inspectionCharge: number;
  serviceCharge: number;
  /** True when the whole price is known up front, so it can be paid online. */
  prepayable: boolean;
  total: number;
  subtotal: number;
  taxBreakup: { cgst: number; sgst: number; igst: number };
  roundOff: number;
  items: { description: string; qty: number; unitPrice: number; taxRateId?: string; lineTotal: number }[];
  quotedAt: Date;
}

export interface BookingPlan {
  hours?: number;
  helpers?: number;
  quantity?: number;
  optionKey?: string;
}

type PricedService = Pick<IService, 'categoryId' | 'pricing'>;

export const MAX_BOOKING_QUANTITY = 10;

/**
 * The one place that decides how a service is charged:
 * - Home appliances: a service charge per appliance; parts are added later
 *   through an estimate the customer approves (ESTIMATE).
 * - Everything else (pest control, beauty & salon, ClapPro helpers, …): a
 *   fixed price, optionally per admin-set variant such as BHK (FIXED).
 *   A help service the admin explicitly marked HOURLY stays hourly.
 * No service carries a visiting charge.
 */
export async function effectivePricing(service: PricedService) {
  const category = await MasterModel.findById(service.categoryId).select('key label meta').lean();
  const appliance = category?.key === 'HOME_APPLIANCES' || /appliance/i.test(category?.label ?? '');
  const help = category?.key === 'HELP_NOW' || category?.meta?.vertical === 'HELP_NOW';
  const pricing = service.pricing;
  const options = (pricing.options ?? []).filter((option) => option.price > 0);
  const mode: PricingMode = appliance ? 'ESTIMATE' : help && pricing.mode === 'HOURLY' && !options.length ? 'HOURLY' : 'FIXED';
  const basePrice = pricing.basePrice > 0 ? pricing.basePrice : (pricing.hourlyRate ?? 0);
  const serviceCharge = pricing.inspectionCharge > 0 ? pricing.inspectionCharge : pricing.basePrice;
  return {
    mode,
    basePrice: mode === 'ESTIMATE' ? serviceCharge : basePrice,
    hourlyRate: pricing.hourlyRate ?? pricing.basePrice,
    inspectionCharge: mode === 'ESTIMATE' ? serviceCharge : 0,
    serviceCharge: mode === 'ESTIMATE' ? serviceCharge : 0,
    visitingCharge: 0,
    emergencyCharge: pricing.emergencyCharge ?? 0,
    ...(pricing.mrp && pricing.mrp > 0 ? { mrp: pricing.mrp } : {}),
    ...(options.length ? { options: options.map(({ key, label, price, mrp }) => ({ key, label, price, ...(mrp && mrp > price ? { mrp } : {}) })) } : {}),
  };
}

function pickOption(options: IPriceOption[] | undefined, key?: string) {
  if (!options?.length) return undefined;
  if (!key) throw new ConflictError('Choose an option for this service', 'OPTION_REQUIRED');
  const option = options.find((o) => o.key.toLowerCase() === key.toLowerCase());
  if (!option) throw new ConflictError('That option is no longer available. Please choose again.', 'OPTION_UNAVAILABLE');
  return option;
}

export async function quoteService(service: PricedService & { taxRateId?: { toString(): string } }, plan: BookingPlan = {}, states: { branchState: string; customerState: string } = { branchState: 'IN', customerState: 'IN' }): Promise<BookingPrice> {
  const pricing = await effectivePricing(service);
  const hours = pricing.mode === 'HOURLY' ? (plan.hours ?? 1) : 1;
  const helpers = pricing.mode === 'HOURLY' ? (plan.helpers ?? 1) : 1;
  const quantity = plan.quantity ?? 1;
  if (!Number.isInteger(hours) || hours < 1 || hours > 16 || !Number.isInteger(helpers) || helpers < 1 || helpers > 4) throw new ConflictError('Choose 1–16 hours and 1–4 helpers', 'INVALID_PLAN');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_BOOKING_QUANTITY) throw new ConflictError(`Choose between 1 and ${MAX_BOOKING_QUANTITY}`, 'INVALID_QUANTITY');
  const option = pricing.mode === 'FIXED' ? pickOption(pricing.options, plan.optionKey) : undefined;
  const unitPrice = pricing.mode === 'HOURLY' ? pricing.hourlyRate : option ? option.price : pricing.basePrice;
  if (unitPrice <= 0 && pricing.mode !== 'ESTIMATE') throw new ConflictError('This service needs a price before it can be booked', 'PRICE_NOT_CONFIGURED');
  const taxRateId = service.taxRateId?.toString();
  const item = pricing.mode === 'HOURLY'
    ? { description: `Booked work: ${hours} hours × ${helpers} helpers`, qty: quantity, unitPrice: unitPrice * hours * helpers }
    : pricing.mode === 'FIXED'
      ? { description: option ? `Fixed service · ${option.label}` : 'Fixed service', qty: quantity, unitPrice }
      : { description: quantity > 1 ? `Service charge (${quantity} appliances)` : 'Service charge', qty: quantity, unitPrice: pricing.serviceCharge };
  const items = item.unitPrice > 0 ? [{ ...item, taxRateId }] : [];
  const totals = await computeDocumentTotals(items, 0, states.branchState, states.customerState);
  return {
    mode: pricing.mode,
    unitPrice,
    hours,
    helpers,
    quantity,
    ...(option ? { option: { key: option.key, label: option.label, price: option.price } } : {}),
    visitingCharge: 0,
    inspectionCharge: pricing.inspectionCharge,
    serviceCharge: pricing.serviceCharge,
    prepayable: pricing.mode !== 'ESTIMATE' && totals.total > 0,
    total: totals.total,
    subtotal: totals.subtotal,
    taxBreakup: totals.taxBreakup,
    roundOff: totals.roundOff,
    items: totals.items,
    quotedAt: new Date(),
  };
}

/** Throws when an active service could not be booked at its current price. */
export async function assertServicePriced(service: PricedService & { taxRateId?: { toString(): string } }) {
  const pricing = await effectivePricing(service);
  await quoteService(service, { optionKey: pricing.options?.[0]?.key });
}
