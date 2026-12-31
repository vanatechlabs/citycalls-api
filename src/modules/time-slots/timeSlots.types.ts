import type { IMaster } from '../config/master.model';
import { isTime } from './slotTime';

// A visit time customers can book. The records are the APPOINTMENT_SLOT
// masters (Masters → Time Slots); everything beyond the name sits in `meta`
// and is optional, so a slot saved years ago works without any of it.

export const SLOT_REASONS = ['FULL', 'STARTED', 'CUTOFF', 'BLOCKED'] as const;
export type SlotReason = (typeof SLOT_REASONS)[number];

/** Closed for a while, for some or all branches, with the reason and an end. */
export interface SlotBlock {
  id: string;
  reason: string;
  startsAt: Date;
  endsAt: Date;
  /** Empty = every branch the slot is offered in. */
  branchIds: string[];
  createdBy?: string;
  createdAt?: Date;
}

export interface TimeSlot {
  id: string;
  key: string;
  label: string;
  /** Missing only on old entries such as "Morning". */
  startTime?: string;
  endTime?: string;
  order: number;
  active: boolean;
  /** Places per branch per day; null = the branch's own dailyCapacityPerSlot. */
  capacity: number | null;
  /** 0 = Sunday; empty = every day. */
  weekdays: number[];
  /** Both empty = every service. Otherwise a service fits by its category or by itself. */
  businessCategories: string[];
  serviceIds: string[];
  /** Empty = everywhere. */
  branchIds: string[];
  pincodes: string[];
  /** Booking closes this many minutes before the start. */
  cutoffMinutes: number;
  blocks: SlotBlock[];
  /** Names it had before: bookings made with them still count here. */
  aliases: string[];
}

const texts = (value: unknown) => (Array.isArray(value) ? value.map(String).filter(Boolean) : []);

/** A master read as a slot; anything missing or broken falls back to "no rule". */
export function toTimeSlot(master: Pick<IMaster, '_id' | 'key' | 'label' | 'sortOrder' | 'active'> & { meta?: unknown }): TimeSlot {
  const meta = (master.meta ?? {}) as Record<string, unknown>;
  const capacity = Number(meta.capacity);
  const cutoff = Number(meta.cutoffMinutes);
  return {
    id: String(master._id),
    key: master.key,
    label: master.label,
    ...(isTime(meta.startTime) && isTime(meta.endTime) ? { startTime: meta.startTime, endTime: meta.endTime } : {}),
    order: master.sortOrder ?? 0,
    active: master.active !== false,
    capacity: meta.capacity != null && Number.isInteger(capacity) && capacity >= 1 ? capacity : null,
    weekdays: Array.isArray(meta.weekdays) ? meta.weekdays.map(Number).filter((day) => day >= 0 && day <= 6) : [],
    businessCategories: texts(meta.businessCategories),
    serviceIds: texts(meta.serviceIds),
    branchIds: texts(meta.branchIds),
    pincodes: texts(meta.pincodes),
    cutoffMinutes: Number.isInteger(cutoff) && cutoff > 0 ? cutoff : 0,
    blocks: (Array.isArray(meta.blocks) ? meta.blocks as SlotBlock[] : []).map((block) => ({ ...block, startsAt: new Date(block.startsAt), endsAt: new Date(block.endsAt), branchIds: texts(block.branchIds) })),
    aliases: texts(meta.aliases),
  };
}
