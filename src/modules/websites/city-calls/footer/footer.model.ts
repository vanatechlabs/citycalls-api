import { Document, Schema, model } from 'mongoose';
import { ActorSnapshot, actorSnapshotSchema } from '../../../../lib/actor';

export const FOOTER_KEY = 'footer';

// The one citycalls.in footer; `content` is checked by footerSchema
// (footer.validation.ts) before every save.
export interface ICityCallsFooter extends Document {
  key: string;
  content: Record<string, unknown>;
  updatedBy?: ActorSnapshot;
  createdAt: Date;
  updatedAt: Date;
}

const footerSchema = new Schema<ICityCallsFooter>(
  {
    key: { type: String, required: true, unique: true, default: FOOTER_KEY },
    content: { type: Schema.Types.Mixed, required: true },
    updatedBy: { type: actorSnapshotSchema },
  },
  { timestamps: true, minimize: false }
);

export const CityCallsFooterModel = model<ICityCallsFooter>('CityCallsFooter', footerSchema, 'cityCallsFooter');
