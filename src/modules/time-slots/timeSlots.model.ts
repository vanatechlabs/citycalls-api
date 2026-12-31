import { Schema, model } from 'mongoose';

// Touched by every change to the slot list, so two people adding overlapping
// slots at the same moment can't both succeed. The slots themselves are the
// APPOINTMENT_SLOT masters; nothing about them is kept here.
interface SlotListLock { _id: string; changes: number }

const lockSchema = new Schema<SlotListLock>({ _id: { type: String, required: true }, changes: { type: Number, default: 0 } }, { versionKey: false });

export const SlotListLockModel = model<SlotListLock>('SlotListLock', lockSchema, 'timeslotlistlock');
