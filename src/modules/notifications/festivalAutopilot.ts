import { Schema, model, Types } from 'mongoose';
import { PushCampaignModel, PushAudience } from './pushCampaigns.model';
import { StorefrontThemeModel } from '../customer-app/storefront/storefront.model';
import {
  addDays, daysBetween, festivalForDay, festivalMessages, festivalsBetween, indiaDate, indiaDateTime,
  type FestivalOccurrence, type FestivalTheme,
} from './festivalCalendar';
import type { AccessTokenPayload } from '../../lib/jwt';

// Festival autopilot: during every festival window the server schedules one
// push a day to the customer app (countdown → the day → after), plus a
// greeting to the field & vendor app on the day itself. Nothing to seed: the
// settings below have defaults until an admin changes them, and the plan is
// made from festivalCalendar.ts + App Themes a couple of days ahead.

export interface AutopilotSettings {
  enabled: boolean;
  /** HH:mm India time. */
  sendTime: string;
  /** Greet the field & vendor app on the festival day too. */
  fieldGreeting: boolean;
  /** Festival ids (e.g. "holi-2027") the admin switched off. */
  skipped: string[];
}

const DEFAULTS: AutopilotSettings = { enabled: true, sendTime: '09:00', fieldGreeting: true, skipped: [] };

const settingsSchema = new Schema(
  {
    key: { type: String, enum: ['FESTIVALS'], required: true, unique: true },
    enabled: { type: Boolean, default: DEFAULTS.enabled },
    sendTime: { type: String, default: DEFAULTS.sendTime, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    fieldGreeting: { type: Boolean, default: DEFAULTS.fieldGreeting },
    skipped: { type: [String], default: [] },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'pushautopilot' }
);
export const PushAutopilotModel = model('PushAutopilot', settingsSchema);

const PLAN_AHEAD_DAYS = 2;
// A day's send may still go out this long after its time (e.g. after a deploy).
const GRACE_MS = 3 * 60 * 60 * 1000;
const OVERVIEW_DAYS = 120;

export async function getAutopilotSettings(): Promise<AutopilotSettings> {
  const doc = await PushAutopilotModel.findOne({ key: 'FESTIVALS' }).lean();
  return {
    enabled: doc?.enabled ?? DEFAULTS.enabled,
    sendTime: doc?.sendTime ?? DEFAULTS.sendTime,
    fieldGreeting: doc?.fieldGreeting ?? DEFAULTS.fieldGreeting,
    skipped: doc?.skipped ?? [],
  };
}

async function festiveThemes(): Promise<FestivalTheme[]> {
  const themes = await StorefrontThemeModel.find(
    { festive: true, active: true, startsAt: { $exists: true, $ne: null } },
    { key: 1, name: 1, base: 1, eyebrow: 1, startsAt: 1, endsAt: 1 }
  ).lean();
  return themes.map((t) => ({ key: t.key, name: t.name, base: t.base, eyebrow: t.eyebrow, startsAt: t.startsAt, endsAt: t.endsAt }));
}

const autoKeyFor = (occ: FestivalOccurrence, date: string, audience: PushAudience) => `festival:${occ.id}:${date}:${audience}`;

/** Schedules the festival messages for today and the next two days (once each). */
export async function planFestivalPushes(now = new Date()): Promise<number> {
  const settings = await getAutopilotSettings();
  if (!settings.enabled) return 0;
  const today = indiaDate(now);
  const list = festivalsBetween(today, addDays(today, PLAN_AHEAD_DAYS), await festiveThemes())
    .filter((o) => !settings.skipped.includes(o.id));
  let created = 0;
  for (let d = 0; d <= PLAN_AHEAD_DAYS; d++) {
    const date = addDays(today, d);
    const occ = festivalForDay(date, list);
    if (!occ) continue;
    const at = indiaDateTime(date, settings.sendTime);
    if (at.getTime() < now.getTime() - GRACE_MS) continue;
    const msgs = festivalMessages(occ, date);
    const sends: { audience: PushAudience; title: string; body: string }[] = [{ audience: 'CUSTOMER', ...msgs.customer }];
    if (msgs.field && settings.fieldGreeting) sends.push({ audience: 'VENDOR', ...msgs.field });
    for (const send of sends) {
      const autoKey = autoKeyFor(occ, date, send.audience);
      // Planned already (or cancelled by hand, which keeps its key).
      if (await PushCampaignModel.exists({ autoKey })) continue;
      try {
        await PushCampaignModel.create({
          title: send.title,
          body: send.body,
          audience: send.audience,
          status: 'SCHEDULED',
          scheduledAt: at,
          repeat: 'NONE',
          autoKey,
          festivalId: occ.id,
          festivalDate: date,
        });
        created += 1;
      } catch (error) {
        // Another server copy planned it at the same moment.
        if ((error as { code?: number }).code === 11000) continue;
        throw error;
      }
    }
  }
  return created;
}

let lastPlanAt = 0;
/** Called every scheduler cycle; plans at most every five minutes. */
export async function planFestivalPushesIfDue(): Promise<void> {
  if (Date.now() - lastPlanAt < 5 * 60 * 1000) return;
  lastPlanAt = Date.now();
  await planFestivalPushes();
}

/**
 * Cancels planned (not yet sent) autopilot messages and frees their day, so
 * they come back if the festival or the autopilot is switched on again. A
 * day cancelled by hand from the history keeps its key and never comes back.
 */
async function releasePlanned(filter: Record<string, unknown>, actor: AccessTokenPayload) {
  const planned = await PushCampaignModel.find({ ...filter, status: 'SCHEDULED', autoKey: { $exists: true } }, { autoKey: 1 }).lean();
  const stamp = Date.now();
  for (const c of planned) {
    await PushCampaignModel.updateOne(
      { _id: c._id, status: 'SCHEDULED' },
      { $set: { status: 'CANCELLED', cancelledAt: new Date(), cancelledBy: new Types.ObjectId(actor.sub), autoKey: `${c.autoKey}#off-${stamp}` } }
    );
  }
}

export interface AutopilotUpdate {
  enabled?: boolean;
  sendTime?: string;
  fieldGreeting?: boolean;
  skip?: { festivalId: string; skipped: boolean };
}

export async function updateFestivalAutopilot(input: AutopilotUpdate, actor: AccessTokenPayload) {
  const before = await getAutopilotSettings();
  const set: Record<string, unknown> = { updatedBy: new Types.ObjectId(actor.sub) };
  if (input.enabled !== undefined) set.enabled = input.enabled;
  if (input.sendTime !== undefined) set.sendTime = input.sendTime;
  if (input.fieldGreeting !== undefined) set.fieldGreeting = input.fieldGreeting;
  const update: Record<string, unknown> = { $set: set };
  if (input.skip) update[input.skip.skipped ? '$addToSet' : '$pull'] = { skipped: input.skip.festivalId };
  await PushAutopilotModel.findOneAndUpdate({ key: 'FESTIVALS' }, update, { upsert: true, setDefaultsOnInsert: true });

  if (input.enabled === false) await releasePlanned({}, actor);
  if (input.skip?.skipped) await releasePlanned({ festivalId: input.skip.festivalId }, actor);
  if (input.fieldGreeting === false) await releasePlanned({ audience: 'VENDOR' }, actor);
  if (input.sendTime && input.sendTime !== before.sendTime) {
    // Move what is already planned to the new time (if it is still ahead).
    const planned = await PushCampaignModel.find({ status: 'SCHEDULED', autoKey: { $exists: true } }, { festivalDate: 1 }).lean();
    for (const c of planned) {
      if (!c.festivalDate) continue;
      const at = indiaDateTime(c.festivalDate, input.sendTime);
      if (at.getTime() > Date.now()) await PushCampaignModel.updateOne({ _id: c._id, status: 'SCHEDULED' }, { $set: { scheduledAt: at } });
    }
  }
  // Re-plan now: a festival switched back on gets its days again.
  lastPlanAt = Date.now();
  await planFestivalPushes();
  return getFestivalAutopilot();
}

type DayState = 'SCHEDULED' | 'SENDING' | 'SENT' | 'FAILED' | 'CANCELLED' | 'PLANNED' | 'NOT_SENT' | 'OFF' | 'SKIPPED' | 'OTHER_FESTIVAL';

/** The admin's view: settings, and every festival in the next four months day by day. */
export async function getFestivalAutopilot(now = new Date()) {
  const settings = await getAutopilotSettings();
  const today = indiaDate(now);
  const all = festivalsBetween(today, addDays(today, OVERVIEW_DAYS), await festiveThemes());
  const active = all.filter((o) => !settings.skipped.includes(o.id));
  const campaigns = await PushCampaignModel.find(
    { festivalId: { $in: all.map((o) => o.id) }, autoKey: { $not: /#off-/ } },
    { status: 1, audience: 1, festivalId: 1, festivalDate: 1, scheduledAt: 1, sentAt: 1, stats: 1, pushSkipped: 1, title: 1, body: 1 }
  ).lean();

  const festivals = all.map((occ) => {
    const skipped = settings.skipped.includes(occ.id);
    const days = Array.from({ length: daysBetween(occ.start, occ.end) + 1 }, (_, i) => addDays(occ.start, i)).map((date) => {
      const msgs = festivalMessages(occ, date);
      const at = indiaDateTime(date, settings.sendTime);
      const mine = campaigns.filter((c) => c.festivalId === occ.id && c.festivalDate === date);
      const customer = mine.find((c) => c.audience === 'CUSTOMER');
      const field = mine.find((c) => c.audience === 'VENDOR');
      const speaker = festivalForDay(date, active);
      let state: DayState;
      if (customer) state = customer.status;
      else if (at.getTime() < now.getTime() - GRACE_MS) state = 'NOT_SENT';
      else if (!settings.enabled) state = 'OFF';
      else if (skipped) state = 'SKIPPED';
      else if (speaker && speaker.id !== occ.id) state = 'OTHER_FESTIVAL';
      else state = 'PLANNED';
      return {
        date,
        phase: msgs.phase,
        at,
        state,
        otherFestival: state === 'OTHER_FESTIVAL' ? speaker?.name : undefined,
        customer: customer ? { title: customer.title, body: customer.body } : msgs.customer,
        field: field ? { title: field.title, body: field.body } : settings.fieldGreeting ? msgs.field : undefined,
        campaignId: customer?._id,
        fieldCampaignId: field?._id,
        stats: customer?.status === 'SENT' ? customer.stats : undefined,
        pushSkipped: customer?.pushSkipped,
      };
    });
    return { ...occ, skipped, days };
  });
  return { settings, today, festivals };
}
