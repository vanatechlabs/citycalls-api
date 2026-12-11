import { Document, Schema, model } from 'mongoose';
import { ActorSnapshot, actorSnapshotSchema } from '../../../../lib/actor';

// One uploaded SEO file (e.g. llms.txt), served at citycalls.in/<name>.
export interface ISeoFile extends Document {
  name: string;
  content: string;
  sizeBytes: number;
  updatedBy?: ActorSnapshot;
  createdAt: Date;
  updatedAt: Date;
}

const seoFileSchema = new Schema<ISeoFile>(
  {
    name: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 110 },
    content: { type: String, required: true },
    sizeBytes: { type: Number, required: true, min: 1 },
    updatedBy: { type: actorSnapshotSchema },
  },
  { timestamps: true }
);

export const SeoFileModel = model<ISeoFile>('CityCallsSeoFile', seoFileSchema, 'cityCallsSeoFiles');
