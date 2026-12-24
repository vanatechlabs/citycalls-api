import { Document, Schema, model } from 'mongoose';
import { ActorSnapshot, actorSnapshotSchema } from '../../../../lib/actor';

export const CITY_CARDS_KEY = 'city-cards';

// The one "… in your city" section of the Home Appliance service pages;
// `content` is checked by cityCardsSchema (cityCards.validation.ts) on save.
export interface ICityCards extends Document {
  key: string;
  content: Record<string, unknown>;
  updatedBy?: ActorSnapshot;
  createdAt: Date;
  updatedAt: Date;
}

const cityCardsSchema = new Schema<ICityCards>(
  {
    key: { type: String, required: true, unique: true, default: CITY_CARDS_KEY },
    content: { type: Schema.Types.Mixed, required: true },
    updatedBy: { type: actorSnapshotSchema },
  },
  { timestamps: true, minimize: false }
);

export const CityCardsModel = model<ICityCards>('CityCallsCityCards', cityCardsSchema, 'cityCallsCityCards');
