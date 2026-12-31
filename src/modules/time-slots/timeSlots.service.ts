import { randomUUID } from 'crypto';
import mongoose, { ClientSession, Types } from 'mongoose';
import { resolveActor } from '../../lib/actor';
import { logActivity } from '../../lib/auditLog';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { MasterModel } from '../config/master.model';
import { BranchModel } from '../organization/organization.model';
import { RegistrationModel } from '../registrations/registration.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { businessCategoriesOfServices } from '../skills/businessCategory';
import { checkDay, loadTimeSlots } from './slotAvailability';
import { indiaMoment, isTime, slotLabel, timesFromLabel, toIndiaDay, toMinutes } from './slotTime';
import { SlotListLockModel } from './timeSlots.model';
import { TimeSlot, toTimeSlot } from './timeSlots.types';
import { BlockInput, TimeSlotInput, updateTimeSlotSchema } from './timeSlots.validation';

const TYPE = 'APPOINTMENT_SLOT' as const;
/** Settings kept in the master's meta; the name, order and on/off are the master's own fields. */
const META_FIELDS = ['startTime', 'endTime', 'capacity', 'weekdays', 'businessCategories', 'serviceIds', 'branchIds', 'pincodes', 'cutoffMinutes'] as const;
const MAX_BLOCKS = 50;
const NOT_FOUND = 'Time slot not found';

export const listTimeSlots = () => loadTimeSlots();

const invalid = (field: string, message: string) => new AppError(422, message, [{ field, code: 'INVALID', message }]);

const shareAny = (a: string[], b: string[]) => a.some((value) => b.includes(value));

/** Whether some booking could be offered both slots, so their times must not overlap. */
async function meet(a: TimeSlot, b: TimeSlot, categoryOf: (serviceIds: string[]) => Promise<string[]>): Promise<boolean> {
  if (a.weekdays.length && b.weekdays.length && !a.weekdays.some((day) => b.weekdays.includes(day))) return false;
  if (a.branchIds.length && b.branchIds.length && !shareAny(a.branchIds, b.branchIds)) return false;
  if (a.pincodes.length && b.pincodes.length && !shareAny(a.pincodes, b.pincodes)) return false;
  const limitedA = a.businessCategories.length + a.serviceIds.length > 0;
  const limitedB = b.businessCategories.length + b.serviceIds.length > 0;
  if (!limitedA || !limitedB) return true;
  return shareAny(a.businessCategories, b.businessCategories) || shareAny(a.serviceIds, b.serviceIds)
    || shareAny(await categoryOf(a.serviceIds), b.businessCategories) || shareAny(await categoryOf(b.serviceIds), a.businessCategories);
}

async function assertNoOverlap(slot: TimeSlot, all: TimeSlot[]) {
  if (!slot.active || !slot.startTime || !slot.endTime) return;
  const categoryOf = async (serviceIds: string[]) => [...(await businessCategoriesOfServices(serviceIds)).values()];
  for (const other of all) {
    if (other.id === slot.id || !other.active || !isTime(other.startTime) || !isTime(other.endTime)) continue;
    const overlaps = toMinutes(slot.startTime) < toMinutes(other.endTime) && toMinutes(other.startTime) < toMinutes(slot.endTime);
    if (overlaps && await meet(slot, other, categoryOf)) {
      throw new ConflictError(`These times overlap with "${other.label}". Change the times, or limit one of them to other days, branches or services.`, 'SLOT_OVERLAP');
    }
  }
}

async function assertKnownBranches(ids: string[]) {
  if (!ids.length) return;
  if (await BranchModel.countDocuments({ _id: { $in: ids } }) !== ids.length) throw invalid('branchIds', 'One of the branches no longer exists. Reload and pick again.');
}

/** Runs a change to the list on its own; transient clashes are retried by the driver. */
async function changeList<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  // Made outside the transaction: two first-ever changes would fight over creating it.
  await SlotListLockModel.updateOne({ _id: 'slots' }, { $setOnInsert: { changes: 0 } }, { upsert: true }).catch((error: { code?: number }) => {
    if (error.code !== 11000) throw error;
  });
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      await SlotListLockModel.updateOne({ _id: 'slots' }, { $inc: { changes: 1 } }, { session });
      return work(session);
    });
  } finally {
    await session.endSession();
  }
}

function audit(actor: AccessTokenPayload, id: string, action: string, oldValue?: unknown, newValue?: unknown, reason?: string) {
  return logActivity({ entityType: 'TIME_SLOT', entityId: id, user: actor, action, module: 'config', oldValue, newValue, reason });
}

function freeKey(startTime: string, endTime: string, taken: Set<string>) {
  const short = (value: string) => (value.endsWith(':00') ? value.slice(0, 2) : value.replace(':', ''));
  const base = `SLOT_${short(startTime)}_${short(endTime)}`;
  for (let n = 1; ; n += 1) {
    const key = n === 1 ? base : `${base}_${n}`;
    if (!taken.has(key)) return key;
  }
}

/** Two slots of the same name in one list would share their bookings, so the name must be free wherever both are offered. */
async function assertNameFree(slot: TimeSlot, all: TimeSlot[]) {
  const twin = all.find((other) => other.id !== slot.id && other.active && other.label.toLowerCase() === slot.label.toLowerCase());
  if (!twin || !slot.active) return;
  if (await meet(slot, twin, async (ids) => [...(await businessCategoriesOfServices(ids)).values()])) throw new ConflictError(`"${slot.label}" is already in the list`, 'DUPLICATE_SLOT');
}

export async function createTimeSlot(input: TimeSlotInput & { startTime: string; endTime: string; key?: string }, actor: AccessTokenPayload): Promise<TimeSlot> {
  const branchIds = input.branchIds ?? [];
  await assertKnownBranches(branchIds);
  const saved = await changeList(async (session) => {
    const all = await loadTimeSlots(session);
    const label = input.label ?? slotLabel(input as { startTime: string; endTime: string });
    const meta = Object.fromEntries(META_FIELDS.flatMap((field) => (input[field] === undefined ? [] : [[field, input[field]]])));
    const row = {
      _id: new Types.ObjectId(), masterType: TYPE, label, meta, active: input.active ?? true,
      key: input.key ?? freeKey(input.startTime, input.endTime, new Set(all.map((slot) => slot.key))),
      // New slots fall into place by their start time.
      sortOrder: input.order ?? all.filter((slot) => slot.startTime && slot.startTime <= input.startTime).reduce((last, slot) => Math.max(last, slot.order), 0),
    };
    const slot = toTimeSlot(row);
    await assertNoOverlap(slot, all);
    await assertNameFree(slot, all);
    const [created] = await MasterModel.create([row], { session });
    return toTimeSlot(created);
  });
  await audit(actor, saved.id, 'TIME_SLOT_CREATED', undefined, saved);
  return saved;
}

export async function updateTimeSlot(id: string, input: TimeSlotInput, actor: AccessTokenPayload): Promise<TimeSlot> {
  if (input.branchIds) await assertKnownBranches(input.branchIds);
  const { before, saved } = await changeList(async (session) => {
    const all = await loadTimeSlots(session);
    const current = all.find((slot) => slot.id === id);
    if (!current) throw new NotFoundError(NOT_FOUND);
    const { label, order, active, ...settings } = input;
    const next: TimeSlot = {
      ...current,
      ...Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)),
      ...(order !== undefined ? { order } : {}),
      ...(active !== undefined ? { active } : {}),
    };
    if (Boolean(next.startTime) !== Boolean(next.endTime)) throw invalid('endTime', 'Give the slot a start and an end time');
    if (next.startTime && next.endTime && toMinutes(next.startTime) >= toMinutes(next.endTime)) throw invalid('endTime', 'The end time must be after the start time');
    const timesMoved = next.startTime !== current.startTime || next.endTime !== current.endTime;
    // A name made from the times follows them; a name somebody typed stays.
    const madeFromTimes = current.startTime && current.endTime && current.label === slotLabel({ startTime: current.startTime, endTime: current.endTime });
    next.label = label ?? (timesMoved && madeFromTimes && next.startTime && next.endTime ? slotLabel({ startTime: next.startTime, endTime: next.endTime }) : current.label);
    // Bookings keep the name they were made with, so the slot remembers it.
    next.aliases = [...new Set([...current.aliases, ...(next.label !== current.label ? [current.label] : [])])].filter((alias) => alias !== next.label).slice(-20);

    const placeChanged = timesMoved || active !== undefined || ['weekdays', 'businessCategories', 'serviceIds', 'branchIds', 'pincodes'].some((field) => settings[field as keyof typeof settings] !== undefined);
    if (placeChanged) await assertNoOverlap(next, all);
    if (placeChanged || next.label !== current.label) await assertNameFree(next, all);

    const set: Record<string, unknown> = { label: next.label, sortOrder: next.order, active: next.active };
    // Field by field: a block added by someone else in the meantime stays.
    for (const field of META_FIELDS) if (settings[field] !== undefined) set[`meta.${field}`] = settings[field];
    if (next.label !== current.label) set['meta.aliases'] = next.aliases;
    // Some old masters have meta: null, which can't be written into.
    await MasterModel.updateOne({ _id: id, masterType: TYPE, meta: null }, { $set: { meta: {} } }, { session });
    const doc = await MasterModel.findOneAndUpdate({ _id: id, masterType: TYPE }, { $set: set }, { new: true, session });
    if (!doc) throw new NotFoundError(NOT_FOUND);
    return { before: current, saved: toTimeSlot(doc) };
  });
  await audit(actor, id, 'TIME_SLOT_UPDATED', before, saved);
  return saved;
}

/** Saves the order as sent. Every slot must be in it, so two people sorting at once can't mix their lists. */
export async function reorderTimeSlots(ids: string[], actor: AccessTokenPayload): Promise<TimeSlot[]> {
  const before = await changeList(async (session) => {
    const all = await loadTimeSlots(session);
    const known = new Set(all.map((slot) => slot.id));
    if (ids.length !== all.length || ids.some((id) => !known.has(id))) throw new ConflictError('The list changed meanwhile. Reload the page and sort again.', 'STALE_LIST');
    await MasterModel.bulkWrite(ids.map((id, sortOrder) => ({ updateOne: { filter: { _id: new Types.ObjectId(id), masterType: TYPE }, update: { $set: { sortOrder } } } })), { session });
    return all.map((slot) => slot.id);
  });
  await audit(actor, ids[0], 'TIME_SLOTS_REORDERED', before, ids);
  return listTimeSlots();
}

/** Coming bookings made with this slot's name, now or before. */
async function comingBookings(slot: TimeSlot) {
  const names = [slot.label, ...slot.aliases];
  const from = indiaMoment(toIndiaDay(new Date()), '00:00');
  const [jobs, calls] = await Promise.all([
    ServiceRequestModel.countDocuments({ scheduledSlot: { $in: names }, scheduledDate: { $gte: from }, status: { $nin: ['CANCELLED', 'CLOSED'] } }),
    RegistrationModel.countDocuments({ timeSlot: { $in: names }, preferredDate: { $gte: from }, status: { $nin: ['CANCELLED', 'CLOSED'] }, serviceRequestId: null }),
  ]);
  return jobs + calls;
}

export async function deleteTimeSlot(id: string, actor: AccessTokenPayload) {
  const master = await MasterModel.findOne({ _id: id, masterType: TYPE });
  if (!master) throw new NotFoundError(NOT_FOUND);
  const slot = toTimeSlot(master);
  const coming = await comingBookings(slot);
  if (coming) throw new ConflictError(`"${slot.label}" has ${coming} coming booking${coming === 1 ? '' : 's'}. Switch it off instead: nobody can book it any more and those bookings stay as they are.`, 'SLOT_IN_USE');
  await master.deleteOne();
  await audit(actor, id, 'TIME_SLOT_DELETED', slot);
}

export async function addBlock(id: string, input: BlockInput, actor: AccessTokenPayload): Promise<TimeSlot> {
  await assertKnownBranches(input.branchIds);
  const block = { id: randomUUID(), reason: input.reason, startsAt: input.startsAt ?? new Date(), endsAt: input.endsAt, branchIds: input.branchIds, createdBy: (await resolveActor(actor.sub)).name, createdAt: new Date() };
  await MasterModel.updateOne({ _id: id, masterType: TYPE, meta: null }, { $set: { meta: {} } });
  const master = await MasterModel.findOneAndUpdate(
    { _id: id, masterType: TYPE },
    // Only the latest ones: old blocks are history nobody looks at here (the audit log keeps them all).
    { $push: { 'meta.blocks': { $each: [block], $slice: -MAX_BLOCKS } } },
    { new: true },
  );
  if (!master) throw new NotFoundError(NOT_FOUND);
  await audit(actor, id, 'TIME_SLOT_BLOCKED', undefined, block, block.reason);
  return toTimeSlot(master);
}

/** Ends a block now (it stays in the list as history), or removes it altogether. */
export async function endBlock(id: string, blockId: string, actor: AccessTokenPayload, remove: boolean): Promise<TimeSlot> {
  const master = await MasterModel.findOneAndUpdate(
    { _id: id, masterType: TYPE, 'meta.blocks.id': blockId },
    remove ? { $pull: { 'meta.blocks': { id: blockId } } } : { $min: { 'meta.blocks.$.endsAt': new Date() } },
    { new: true },
  );
  if (!master) throw new NotFoundError('This block no longer exists');
  await audit(actor, id, remove ? 'TIME_SLOT_BLOCK_REMOVED' : 'TIME_SLOT_UNBLOCKED', { blockId });
  return toTimeSlot(master);
}

/** Booked and free places per slot on a day, for one branch or all of them. */
export async function slotUsage(date: string, branchId?: string) {
  const branches = await BranchModel.find({ active: true, ...(branchId ? { _id: branchId } : {}) }).sort({ name: 1 }).limit(100);
  if (branchId && !branches.length) throw new NotFoundError('Branch not found');
  const rows = [];
  for (const branch of branches) {
    const { closed, fromHours, checked, otherBookings } = await checkDay(branch, date);
    rows.push({
      branch: { id: String(branch._id), name: branch.name, placesPerSlot: branch.dailyCapacityPerSlot },
      closed,
      /** Its times are cut from its opening hours (Branches page), so the slot list doesn't apply to it. */
      fromHours,
      slots: checked.map(({ slot, capacity, booked, byChannel, reason, blockedFor }) => ({
        id: slot.id || null, key: slot.key, label: slot.label, startTime: slot.startTime, endTime: slot.endTime,
        capacity, booked, free: Math.max(0, capacity - booked), byChannel, reason, ...(blockedFor ? { blockedFor } : {}),
      })),
      /** Bookings of that day whose time is in no slot any more. */
      otherBookings,
    });
  }
  return { date, branches: rows };
}

// ── The same records through the general Masters API ───────────────────────
// Masters → Time Slots and /masters/APPOINTMENT_SLOT are one list. These keep
// the general API on the same rules, so no slot can be saved around them.

interface MasterInput { key?: string; label?: string; sortOrder?: number; active?: boolean; meta?: Record<string, unknown> }

function settingsFromMaster({ label, sortOrder, active, meta }: MasterInput): Record<string, unknown> {
  const known = Object.fromEntries(META_FIELDS.flatMap((field) => (meta?.[field] === undefined ? [] : [[field, meta[field]]])));
  return { ...known, ...(label !== undefined ? { label } : {}), ...(sortOrder !== undefined ? { order: sortOrder } : {}), ...(active !== undefined ? { active } : {}) };
}
function parseSettings(settings: Record<string, unknown>): TimeSlotInput {
  const parsed = updateTimeSlotSchema.safeParse(settings);
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((issue) => ({ field: issue.path.join('.') || 'meta', code: 'INVALID', message: issue.message })));
  return parsed.data;
}

export async function createSlotMaster(input: MasterInput, actor: AccessTokenPayload) {
  const settings = settingsFromMaster(input);
  const parsed = parseSettings({ ...(settings.startTime ? {} : timesFromLabel(input.label ?? '')), ...settings });
  if (!parsed.startTime || !parsed.endTime) throw invalid('label', 'Give the slot a start and an end time, for example 09:00 AM - 11:00 AM');
  const saved = await createTimeSlot({ ...parsed, startTime: parsed.startTime, endTime: parsed.endTime, key: input.key }, actor);
  return MasterModel.findById(saved.id);
}

export async function updateSlotMaster(id: string, input: MasterInput, actor: AccessTokenPayload) {
  const settings = settingsFromMaster(input);
  if (Object.keys(settings).length) await updateTimeSlot(id, parseSettings(settings), actor);
  if (input.key !== undefined) await MasterModel.updateOne({ _id: id, masterType: TYPE }, { $set: { key: input.key } });
  const master = await MasterModel.findOne({ _id: id, masterType: TYPE });
  if (!master) throw new NotFoundError(NOT_FOUND);
  return master;
}
