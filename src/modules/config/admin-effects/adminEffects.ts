import { Schema, model } from 'mongoose';
import { z } from 'zod';
import { ActorSnapshot, actorSnapshotSchema } from '../../../lib/actor';

// Admin Section → Settings → Sidebar Effects: the admin sidebar's snow,
// snowballs thrown at it, the "Happy New Year" banner, rockets and sky shots —
// each on or off, how often the snowballs, rockets and sky shots come, and
// whether the New Year's ones show only in the New Year's days (20 Dec –
// 10 Jan, IST) or always.

const everySeconds = z.number().int().min(2).max(120);

export const adminEffectsSchema = z.object({
  snow: z.boolean(),
  snowballs: z.boolean(),
  newYear: z.boolean(),
  rockets: z.boolean(),
  skyshots: z.boolean(),
  snowballEverySec: everySeconds,
  rocketEverySec: everySeconds,
  skyshotEverySec: everySeconds,
  onlyNewYearDays: z.boolean(),
}).strict();

export type AdminEffects = z.infer<typeof adminEffectsSchema>;

export const DEFAULT_ADMIN_EFFECTS: AdminEffects = {
  snow: true,
  snowballs: true,
  newYear: true,
  rockets: true,
  skyshots: true,
  snowballEverySec: 5,
  rocketEverySec: 7,
  skyshotEverySec: 7,
  onlyNewYearDays: true,
};

interface EffectsDoc extends AdminEffects {
  _id: string;
  updatedBy?: ActorSnapshot;
  updatedAt?: Date;
}

const effectsSchema = new Schema<EffectsDoc>(
  {
    _id: { type: String, required: true },
    snow: { type: Boolean },
    snowballs: { type: Boolean },
    newYear: { type: Boolean },
    rockets: { type: Boolean },
    skyshots: { type: Boolean },
    snowballEverySec: { type: Number, min: 2, max: 120 },
    rocketEverySec: { type: Number, min: 2, max: 120 },
    skyshotEverySec: { type: Number, min: 2, max: 120 },
    onlyNewYearDays: { type: Boolean },
    updatedBy: { type: actorSnapshotSchema },
  },
  { timestamps: true }
);
const EffectsModel = model<EffectsDoc>('AdminSidebarEffects', effectsSchema, 'adminSidebarEffects');

const EFFECTS_ID = 'default';

// Never saved: the defaults (all on, every 7 seconds, New Year's days only).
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
