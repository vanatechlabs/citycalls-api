import { Document, Schema, Types, model } from 'mongoose';
import type { SceneClip, ThemeGraphics } from './themeGraphics';
import type { CategoryLayout, HomeText } from './homeText';

export const STORE_EFFECTS = [
  'snow', 'stars', 'fairyLights', 'confetti', 'tricolor', 'sparkles',
  'petals', 'kites', 'crescent', 'fireworks', 'diyas', 'balloons', 'hearts', 'lanterns', 'gulal', 'garland',
] as const;
export type StoreEffect = (typeof STORE_EFFECTS)[number];

// Looks an admin theme starts from. Apps know the ones of their own version;
// one from after that (the last row) falls back to classic there, so such a
// theme always goes out with every colour set (themeBases.ts).
export const STORE_THEME_BASES = [
  'classic', 'clappro', 'higlow',
  'christmas', 'newyear', 'sankranti', 'republicday', 'holi', 'eid', 'independenceday', 'rakhi', 'janmashtami', 'ganesh', 'onam', 'navratri', 'diwali',
  'shivratri', 'ramnavami', 'dussehra', 'karwachauth', 'chhath', 'gurunanak',
] as const;

// Festival items: pictures the admin uploads (a character, a 3D object: PNG,
// moving WebP / GIF) placed on the home header.
//   stage  — standing in a row under the banner
//   header — small copies floating behind the greeting
//   corner — one sticker floating above the bottom bar
export const STORE_ITEM_SPOTS = ['stage', 'header', 'corner'] as const;
export const STORE_ITEM_MOTIONS = ['still', 'float', 'bounce', 'swing', 'spin', 'pulse', 'walk'] as const;
export const STORE_ITEM_SIZES = ['sm', 'md', 'lg'] as const;
export const MAX_THEME_ITEMS = 8;

export interface StoreThemeItem {
  /** The uploaded picture's URL. */
  image: string;
  spot: (typeof STORE_ITEM_SPOTS)[number];
  motion: (typeof STORE_ITEM_MOTIONS)[number];
  size: (typeof STORE_ITEM_SIZES)[number];
}

export const STORE_THEME_COLOR_KEYS = [
  'onHeader', 'accent', 'onAccent', 'surface', 'onSurface', 'tag', 'onTag',
  'panel', 'panelBorder', 'panelTitle', 'page', 'pinnedBar',
] as const;
export type StoreThemeColorKey = (typeof STORE_THEME_COLOR_KEYS)[number];

/**
 * A storefront look (colours, effects, greeting) made in the admin panel.
 * - The one marked default is the everyday "normal" look of the All tab.
 * - A theme with a schedule (startsAt–endsAt) takes over the All tab during
 *   that window, e.g. Christmas or Republic Day. Brand tabs keep their own.
 */
export interface IStorefrontTheme extends Document {
  key: string;
  name: string;
  base: string;
  header: string[];
  colors: Partial<Record<StoreThemeColorKey, string>>;
  eyebrow?: string;
  effects: StoreEffect[];
  items: StoreThemeItem[];
  /** 3D look; missing on themes saved before it existed. */
  graphics?: ThemeGraphics;
  graphicsClip?: SceneClip;
  festive: boolean;
  isDefault: boolean;
  active: boolean;
  startsAt?: Date;
  endsAt?: Date;
  priority: number;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const hex = { type: String, trim: true, match: /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/ };

const themeSchema = new Schema<IStorefrontTheme>(
  {
    key: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 40 },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    base: { type: String, enum: STORE_THEME_BASES, default: 'classic' },
    header: { type: [hex], default: [] },
    colors: new Schema(Object.fromEntries(STORE_THEME_COLOR_KEYS.map((key) => [key, hex])), { _id: false }),
    eyebrow: { type: String, trim: true, maxlength: 60 },
    effects: { type: [{ type: String, enum: STORE_EFFECTS }], default: [] },
    items: {
      type: [
        new Schema<StoreThemeItem>(
          {
            image: { type: String, required: true, trim: true, maxlength: 500 },
            spot: { type: String, enum: STORE_ITEM_SPOTS, default: 'stage' },
            motion: { type: String, enum: STORE_ITEM_MOTIONS, default: 'float' },
            size: { type: String, enum: STORE_ITEM_SIZES, default: 'md' },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    // Checked by themeGraphicsSchema on the way in.
    graphics: { type: Schema.Types.Mixed },
    graphicsClip: { type: Schema.Types.Mixed },
    festive: { type: Boolean, default: false },
    isDefault: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
    startsAt: Date,
    endsAt: Date,
    priority: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);
themeSchema.index({ active: 1, endsAt: 1 });
// At most one everyday theme.
themeSchema.index({ isDefault: 1 }, { unique: true, partialFilterExpression: { isDefault: true } });

export const StorefrontThemeModel = model<IStorefrontTheme>('StorefrontTheme', themeSchema, 'customerappstorefrontthemes');

/**
 * The single storefront layout document: tabs and their sections, search
 * hints, the floating nav bubble and checkout rules. Each tab overrides the
 * app's built-in tab with the same id field by field; a tab with no sections
 * keeps the built-in sections, so the admin only changes what they need.
 */
export interface IStorefrontConfig extends Document {
  key: 'default';
  version: number;
  tabs: unknown[];
  searchHints: string[];
  navBubble?: unknown;
  autoCategoryTabs: boolean;
  checkout: { onlinePayment: boolean; payAfterService: boolean };
  /** Missing until the admin styles it: the app then shows its own headline. */
  homeText?: HomeText;
  categoryLayout?: CategoryLayout;
  /** Show the category list on the All tab as well. */
  allTabCategories: boolean;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const configSchema = new Schema<IStorefrontConfig>(
  {
    key: { type: String, enum: ['default'], default: 'default', unique: true },
    version: { type: Number, default: 1 },
    tabs: { type: [Schema.Types.Mixed], default: [] },
    searchHints: { type: [String], default: [] },
    navBubble: { type: Schema.Types.Mixed },
    autoCategoryTabs: { type: Boolean, default: true },
    checkout: {
      onlinePayment: { type: Boolean, default: true },
      payAfterService: { type: Boolean, default: true },
    },
    // Checked by homeText.ts on the way in.
    homeText: { type: Schema.Types.Mixed },
    categoryLayout: { type: Schema.Types.Mixed },
    allTabCategories: { type: Boolean, default: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, minimize: false }
);

export const StorefrontConfigModel = model<IStorefrontConfig>('StorefrontConfig', configSchema, 'customerappstorefrontconfig');
