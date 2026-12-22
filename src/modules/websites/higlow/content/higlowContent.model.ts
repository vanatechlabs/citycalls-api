import { Document, Schema, model } from 'mongoose';
import { ActorSnapshot, actorSnapshotSchema } from '../../../../lib/actor';

// One document per HiGlow website section; `content` is checked against the
// section's spec (higlowContent.spec.ts) before every save.
export interface IHiGlowContentSection extends Document {
  key: string;
  content: Record<string, unknown>;
  updatedBy?: ActorSnapshot;
  createdAt: Date;
  updatedAt: Date;
}

const higlowContentSectionSchema = new Schema<IHiGlowContentSection>(
  {
    key: { type: String, required: true, unique: true, trim: true },
    content: { type: Schema.Types.Mixed, required: true },
    updatedBy: { type: actorSnapshotSchema },
  },
  { timestamps: true, minimize: false }
);

export const HiGlowContentSectionModel = model<IHiGlowContentSection>(
  'HiGlowContentSection',
  higlowContentSectionSchema,
  'higlowContentSections'
);
