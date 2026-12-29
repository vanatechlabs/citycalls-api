import { Schema, model } from 'mongoose';
import { z } from 'zod';
import { ActorSnapshot, actorSnapshotSchema } from '../../../lib/actor';

// Admin Section → Settings → Sidebar Effects: the admin sidebar's snow,
// snowballs thrown at it, the "Happy New Year" banner, rockets and sky shots —
// each on or off; how much snow; how many rockets and sky shots go up at a
// time, how often, how big a rocket's burst and how many shells in a sky shot;
// and whether the New Year's ones show only in the New Year's days (20 Dec –
// 10 Jan, IST) or always.

// [min, max] of each number (the admin form keeps to the same).
export const EFFECT_LIMITS = {
  snowCount: [10, 200],
  snowballEverySec: [2, 120],
  rocketCount: [1, 6],
  rocketEverySec: [2, 120],
  rocketBurstPct: [20, 100],
  skyshotCount: [1, 4],
  skyshotEverySec: [2, 120],
  skyshotShells: [1, 9],
} as const;
type EffectNumber = keyof typeof EFFECT_LIMITS;

const whole = (key: EffectNumber) => z.number().int().min(EFFECT_LIMITS[key][0]).max(EFFECT_LIMITS[key][1]);

export const adminEffectsSchema = z.object({
  snow: z.boolean(),
  snowballs: z.boolean(),
  newYear: z.boolean(),
  rockets: z.boolean(),
  skyshots: z.boolean(),
  snowCount: whole('snowCount'),
  snowballEverySec: whole('snowballEverySec'),
  rocketCount: whole('rocketCount'),
  rocketEverySec: whole('rocketEverySec'),
  rocketBurstPct: whole('rocketBurstPct'),
  skyshotCount: whole('skyshotCount'),
  skyshotEverySec: whole('skyshotEverySec'),
  skyshotShells: whole('skyshotShells'),
  onlyNewYearDays: z.boolean(),
}).strict();

export type AdminEffects = z.infer<typeof adminEffectsSchema>;

export const DEFAULT_ADMIN_EFFECTS: AdminEffects = {
  snow: true,
  snowballs: true,
  newYear: true,
  rockets: true,
  skyshots: true,
  snowCount: 130,
  snowballEverySec: 5,
  rocketCount: 1,
  rocketEverySec: 7,
  rocketBurstPct: 100,
  skyshotCount: 1,
  skyshotEverySec: 7,
  skyshotShells: 9,
  onlyNewYearDays: true,
};

interface EffectsDoc extends AdminEffects {
  _id: string;
  updatedBy?: ActorSnapshot;
  updatedAt?: Date;
}

const limited = (key: EffectNumber) => ({ type: Number, min: EFFECT_LIMITS[key][0], max: EFFECT_LIMITS[key][1] });

const effectsSchema = new Schema<EffectsDoc>(
  {
    _id: { type: String, required: true },
    snow: { type: Boolean },
    snowballs: { type: Boolean },
    newYear: { type: Boolean },
    rockets: { type: Boolean },
    skyshots: { type: Boolean },
    snowCount: limited('snowCount'),
    snowballEverySec: limited('snowballEverySec'),
    rocketCount: limited('rocketCount'),
    rocketEverySec: limited('rocketEverySec'),
    rocketBurstPct: limited('rocketBurstPct'),
    skyshotCount: limited('skyshotCount'),
    skyshotEverySec: limited('skyshotEverySec'),
    skyshotShells: limited('skyshotShells'),
    onlyNewYearDays: { type: Boolean },
    updatedBy: { type: actorSnapshotSchema },
  },
  { timestamps: true }
);
const EffectsModel = model<EffectsDoc>('AdminSidebarEffects', effectsSchema, 'adminSidebarEffects');

const EFFECTS_ID = 'default';

// Never saved: the defaults (all on, every 7 seconds, New Year's days only).
// Saved before a setting existed: that one's default.
export async function getAdminEffects(): Promise<AdminEffects & { updatedBy?: ActorSnapshot; updatedAt?: Date }> {
  const doc = await EffectsModel.findById(EFFECTS_ID).lean();
  if (!doc) return { ...DEFAULT_ADMIN_EFFECTS };
  const saved = Object.fromEntries(
    (Object.keys(DEFAULT_ADMIN_EFFECTS) as (keyof AdminEffects)[]).map((key) => [key, doc[key] ?? DEFAULT_ADMIN_EFFECTS[key]])
  ) as AdminEffects;
  return { ...saved, updatedBy: doc.updatedBy, updatedAt: doc.updatedAt };
}

export async function updateAdminEffects(data: AdminEffects, actor: ActorSnapshot) {
  await EffectsModel.findByIdAndUpdate(EFFECTS_ID, { ...data, updatedBy: actor }, { upsert: true, runValidators: true });
  return getAdminEffects();
}
