import { Schema, Types, model } from 'mongoose';
import { logActivity } from '../../lib/auditLog';
import { ConflictError } from '../../lib/errors';
import { acceptWindowMinutes } from './acceptWindow';
import { AccessTokenPayload } from '../../lib/jwt';
import { UserModel } from '../users/users.model';
import type { OfficeHours } from './officeHours';

// How jobs are handed out: by hand, by the system, or by the system when
// nobody did it within a few minutes. One record for the whole company.

export const DISPATCH_MODES = ['MANUAL', 'AUTO', 'HYBRID'] as const;
export type DispatchMode = (typeof DISPATCH_MODES)[number];

export interface DispatchWeights { skill: number; location: number; availability: number; workload: number; performance: number }

export interface DispatchOverride {
  businessCategory?: string;
  serviceId?: string;
  mode?: DispatchMode;
  delayMinutes?: number;
}

export interface DispatchSettings {
  mode: DispatchMode;
  /** HYBRID: how long the office has before the system picks someone. */
  delayMinutes: number;
  retryMinutes: number;
  maxAttempts: number;
  /** After this many tries without anyone, the office is told once. */
  escalateAfterAttempts: number;
  workingHours: OfficeHours;
  weights: DispatchWeights;
  /** A rule for one service beats a rule for its category, which beats the general setting. */
  serviceOverrides: DispatchOverride[];
  version: number;
}

export const DEFAULT_DISPATCH_SETTINGS: DispatchSettings = {
  mode: 'HYBRID',
  delayMinutes: 10,
  retryMinutes: 5,
  maxAttempts: 24,
  escalateAfterAttempts: 1,
  workingHours: { enabled: true, start: '08:00', end: '21:00', days: [] },
  weights: { skill: 30, location: 25, availability: 15, workload: 15, performance: 15 },
  serviceOverrides: [],
  version: 0,
};

interface SettingsRecord extends DispatchSettings {
  _id: Types.ObjectId;
  key: string;
  /** Jobs booked before this moment never enter the queue by themselves. */
  enabledAt?: Date;
  updatedBy?: Types.ObjectId;
  updatedAt?: Date;
}

const settingsSchema = new Schema<SettingsRecord>(
  {
    key: { type: String, default: 'default', unique: true },
    mode: { type: String, enum: DISPATCH_MODES },
    delayMinutes: Number,
    retryMinutes: Number,
    maxAttempts: Number,
    escalateAfterAttempts: Number,
    workingHours: { type: new Schema<OfficeHours>({ enabled: Boolean, start: String, end: String, days: { type: [Number], default: [] } }, { _id: false }) },
    weights: { type: new Schema<DispatchWeights>({ skill: Number, location: Number, availability: Number, workload: Number, performance: Number }, { _id: false }) },
    serviceOverrides: {
      type: [new Schema<DispatchOverride>({ businessCategory: String, serviceId: String, mode: { type: String, enum: DISPATCH_MODES }, delayMinutes: Number }, { _id: false })],
      default: [],
    },
    version: { type: Number, default: 1 },
    enabledAt: Date,
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);
export const DispatchSettingsModel = model<SettingsRecord>('DispatchSettings', settingsSchema);

const KEY = { key: 'default' };

/** The saved record with every gap filled, so nothing breaks before anyone has opened the settings. */
function withDefaults(saved: Partial<SettingsRecord> | null): DispatchSettings & Pick<SettingsRecord, 'enabledAt' | 'updatedAt' | 'updatedBy'> {
  const d = DEFAULT_DISPATCH_SETTINGS;
  return {
    mode: saved?.mode ?? d.mode,
    delayMinutes: saved?.delayMinutes ?? d.delayMinutes,
    retryMinutes: Math.max(1, saved?.retryMinutes ?? d.retryMinutes),
    maxAttempts: Math.max(1, saved?.maxAttempts ?? d.maxAttempts),
    escalateAfterAttempts: Math.max(1, saved?.escalateAfterAttempts ?? d.escalateAfterAttempts),
    workingHours: { ...d.workingHours, ...saved?.workingHours, days: saved?.workingHours?.days ?? [] },
    weights: { ...d.weights, ...saved?.weights },
    serviceOverrides: saved?.serviceOverrides ?? [],
    version: saved?.version ?? 0,
    enabledAt: saved?.enabledAt,
    updatedAt: saved?.updatedAt,
    updatedBy: saved?.updatedBy,
  };
}

/** Read fresh each time: it is one small record, and two servers must agree on it. */
export async function getDispatchSettings() {
  return withDefaults(await DispatchSettingsModel.findOne(KEY).lean<SettingsRecord>());
}

export interface JobRule { mode: DispatchMode; delayMinutes: number }

/** What applies to one job, after the exceptions for its service or category. */
export function ruleFor(settings: DispatchSettings, job: { serviceId?: string | null; businessCategory?: string | null }): JobRule {
  const exception = settings.serviceOverrides.find((o) => o.serviceId && o.serviceId === job.serviceId)
    ?? settings.serviceOverrides.find((o) => !o.serviceId && o.businessCategory && o.businessCategory === job.businessCategory);
  return { mode: exception?.mode ?? settings.mode, delayMinutes: exception?.delayMinutes ?? settings.delayMinutes };
}

/** For the settings tab: the values, who saved them last, and the accept time kept in Vendor App settings. */
export async function dispatchSettingsView() {
  const { updatedBy, ...settings } = await getDispatchSettings();
  const editor = updatedBy ? await UserModel.findById(updatedBy).select('name').lean() : null;
  return { ...settings, enabledAt: undefined, updatedAt: settings.updatedAt ?? null, updatedByName: editor?.name ?? null, acceptMinutes: acceptWindowMinutes() };
}

export async function saveDispatchSettings(input: DispatchSettings, actor: AccessTokenPayload) {
  const before = await getDispatchSettings();
  const { version, ...values } = input;
  const anyAutomatic = (s: DispatchSettings) => s.mode !== 'MANUAL' || s.serviceOverrides.some((o) => o.mode && o.mode !== 'MANUAL');
  // Switching it on starts from now: jobs that were already waiting stay with
  // the office instead of all being handed out in the next minute.
  const switchedOn = !anyAutomatic(before) && anyAutomatic(input);
  const change = { ...values, version: version + 1, updatedBy: actor.sub, ...(switchedOn || !before.enabledAt ? { enabledAt: new Date() } : {}) };
  let saved: SettingsRecord | null = null;
  try {
    saved = await DispatchSettingsModel.findOneAndUpdate(
      version === 0 ? { ...KEY, version: { $in: [0, null] } } : { ...KEY, version },
      { $set: change },
      { new: true, upsert: version === 0 },
    ).lean<SettingsRecord>();
  } catch (error) {
    // Version 0 means "nothing saved yet"; a clash means somebody just did.
    if ((error as { code?: number }).code !== 11000) throw error;
  }
  if (!saved) throw new ConflictError('Someone else changed these settings just now. Reload the page and make your change again.', 'SETTINGS_CHANGED');
  await logActivity({
    entityType: 'DISPATCH_SETTINGS', entityId: String(saved._id), user: actor, action: 'UPDATED', module: 'dispatch',
    oldValue: { ...before, enabledAt: undefined, updatedAt: undefined, updatedBy: undefined }, newValue: { ...values, version: version + 1 }, sourceApp: 'CRM',
  });
  return dispatchSettingsView();
}

/** Marks the moment automatic assignment came to this database (first start after the update). */
export async function markDispatchEnabled(now = new Date()) {
  const saved = await DispatchSettingsModel.findOneAndUpdate(
    KEY,
    { $setOnInsert: { ...DEFAULT_DISPATCH_SETTINGS, version: 1, enabledAt: now } },
    { new: true, upsert: true },
  ).lean<SettingsRecord>();
  if (saved && !saved.enabledAt) await DispatchSettingsModel.updateOne({ ...KEY, enabledAt: { $exists: false } }, { $set: { enabledAt: now } });
  return saved;
}
