import { Schema, model } from 'mongoose';

// What India Post said about a pincode, so the same one isn't asked for again.
export interface PincodeRecord {
  _id: string;
  /** false: India Post has no such pincode. */
  found: boolean;
  city?: string;
  district?: string;
  state?: string;
  localities: string[];
  fetchedAt: Date;
}

const schema = new Schema<PincodeRecord>(
  {
    _id: { type: String, required: true },
    found: { type: Boolean, required: true },
    city: String,
    district: String,
    state: String,
    localities: { type: [String], default: [] },
    fetchedAt: { type: Date, required: true },
  },
  { versionKey: false },
);
schema.index({ state: 1, district: 1 });

export const PincodeModel = model<PincodeRecord>('Pincode', schema);
