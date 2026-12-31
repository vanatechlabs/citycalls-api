import { Schema, Types, model } from 'mongoose';
import { STORE_ACTION_TYPES } from '../customer-app/storefront/storefront.validation';
import { TEXT_APPS, TextApp } from './appTexts.registry';
import { TIP_FINISHES, TIP_IMAGE_POSITIONS, TIP_LAYOUTS, TIP_MODES, TIP_ORDERS, TIP_PATTERNS, TipStyle } from './tipStyle';

const hex = { type: String, required: true, match: /^#[0-9A-F]{6}$/ };
/** Shared with the partner app's banners. */
export const tipStyleDbSchema = new Schema<TipStyle>({
  from: hex, to: hex, text: hex, accent: hex,
  pattern: { type: String, enum: TIP_PATTERNS, default: 'none' },
  finish: { type: String, enum: TIP_FINISHES, default: 'flat' },
}, { _id: false });

/** A look for tip cards, ready-made or made by the office. Both apps' cards use the same list. */
export interface TipTheme {
  _id: Types.ObjectId;
  name: string;
  style: TipStyle;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const tipThemeSchema = new Schema<TipTheme>({
  name: { type: String, required: true, trim: true, maxlength: 40 },
  style: { type: tipStyleDbSchema, required: true },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
// Two themes with one name can't be told apart in the picker.
tipThemeSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
export const TipThemeModel = model<TipTheme>('TipTheme', tipThemeSchema, 'apptipthemes');

export interface TipButton { text: string; action: { type: string; value?: string } }

/** A card the office made for the customer app's home page. */
export interface AppTip {
  _id: Types.ObjectId;
  tag: string;
  title: string;
  body: string;
  image?: string | null;
  imagePosition: (typeof TIP_IMAGE_POSITIONS)[number];
  layout: (typeof TIP_LAYOUTS)[number];
  /** The look: a saved theme, or colours of this card only. Neither = the CityCalls look. */
  themeId?: Types.ObjectId | null;
  style?: TipStyle | null;
  button?: TipButton | null;
  tabs: string[];
  active: boolean;
  startsAt?: Date | null;
  endsAt?: Date | null;
  order: number;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const tipSchema = new Schema<AppTip>({
  tag: { type: String, trim: true, default: '', maxlength: 24 },
  title: { type: String, required: true, trim: true, maxlength: 60 },
  body: { type: String, trim: true, default: '', maxlength: 160 },
  image: { type: String, default: null },
  imagePosition: { type: String, enum: TIP_IMAGE_POSITIONS, default: 'right' },
  layout: { type: String, enum: TIP_LAYOUTS, default: 'wide' },
  themeId: { type: Schema.Types.ObjectId, ref: 'TipTheme', default: null },
  style: { type: tipStyleDbSchema, default: null },
  button: {
    type: new Schema<TipButton>({
      text: { type: String, required: true },
      action: { type: new Schema({ type: { type: String, enum: STORE_ACTION_TYPES }, value: String }, { _id: false }), required: true },
    }, { _id: false }),
    default: null,
  },
  tabs: { type: [String], default: [] },
  active: { type: Boolean, default: false },
  startsAt: { type: Date, default: null },
  endsAt: { type: Date, default: null },
  order: { type: Number, default: 0 },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
tipSchema.index({ active: 1, order: 1 });
export const AppTipModel = model<AppTip>('AppTip', tipSchema, 'customerapptips');

/** What the home page shows: featured cards, tips or both. One document. */
export interface TipSettings {
  key: 'default';
  mode: (typeof TIP_MODES)[number];
  order: (typeof TIP_ORDERS)[number];
  title: string;
  autoplay: boolean;
  updatedBy?: Types.ObjectId;
}
const tipSettingsSchema = new Schema<TipSettings>({
  key: { type: String, enum: ['default'], default: 'default', unique: true },
  mode: { type: String, enum: TIP_MODES, default: 'FEATURED' },
  order: { type: String, enum: TIP_ORDERS, default: 'FEATURED_FIRST' },
  title: { type: String, trim: true, maxlength: 40, default: 'Tips for you' },
  autoplay: { type: Boolean, default: true },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
export const TipSettingsModel = model<TipSettings>('TipSettings', tipSettingsSchema, 'customerapptipsettings');

/** A text the office changed. No row = the text written in the app. */
export interface AppText { app: TextApp; key: string; value: string; updatedBy?: Types.ObjectId }
const appTextSchema = new Schema<AppText>({
  app: { type: String, enum: TEXT_APPS, required: true },
  key: { type: String, required: true },
  value: { type: String, required: true },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
appTextSchema.index({ app: 1, key: 1 }, { unique: true });
export const AppTextModel = model<AppText>('AppText', appTextSchema, 'apptexts');
