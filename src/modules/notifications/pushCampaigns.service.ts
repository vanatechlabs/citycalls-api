import { Types } from 'mongoose';
import { PushCampaignModel, PushAudience, PushRepeat, IPushCampaign } from './pushCampaigns.model';
import { NotificationModel } from './notificationTemplates.model';
import { CustomerModel } from '../customers/customers.model';
import { EmployeeModel } from '../employees/employees.model';
import { UserModel } from '../users/users.model';
import { isPushEnabled, sendPush } from '../../lib/pushAdapter';
import { emitNotificationNew } from '../../realtime';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import type { AccessTokenPayload } from '../../lib/jwt';

export const BROADCAST_TRIGGER = 'ADMIN_BROADCAST';
const FIELD_APP_ROLES = ['EMPLOYEE', 'TECHNICIAN', 'VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN'];
const VENDOR_USER_ROLES = ['VENDOR_OWNER', 'VENDOR_MANAGER', 'VENDOR_TECHNICIAN'];

export interface CreatePushCampaignInput {
  id?: string;
  title: string;
  body: string;
  imageUrl?: string;
  audience: PushAudience;
  scheduledAt?: Date | null;
  repeat?: PushRepeat;
  repeatUntil?: string;
  dailyTime?: string;
  variants?: { title: string; body: string }[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const MAX_REPEAT_DAYS = 60;

/** When the next daily copy goes out: the next India-time day, at dailyTime (or the same time). */
export function nextDailySendAt(previous: Date, dailyTime: string | undefined, now = Date.now()): Date {
  let next: number;
  if (dailyTime) {
    const [h, m] = dailyTime.split(':').map(Number);
    const indiaDay = Math.floor((previous.getTime() + IST_OFFSET_MS) / DAY_MS);
    next = (indiaDay + 1) * DAY_MS + (h * 60 + m) * 60_000 - IST_OFFSET_MS;
  } else {
    next = previous.getTime() + DAY_MS;
  }
  // The server was down for a while: skip the days already gone (an hour's grace).
  while (next < now - 60 * 60 * 1000) next += DAY_MS;
  return new Date(next);
}

interface Recipient {
  userId?: string;
  tokens: string[];
  // Where a dead token gets removed from.
  source: 'CUSTOMER' | 'EMPLOYEE' | 'USER';
  ownerId: string;
  app: 'CUSTOMER' | 'VENDOR';
}

async function customerRecipients(): Promise<Recipient[]> {
  const customers = await CustomerModel.find(
    { $or: [{ userId: { $exists: true, $ne: null } }, { 'fcmTokens.0': { $exists: true } }] },
    { userId: 1, fcmTokens: 1 }
  ).lean();
  return customers.map((c) => ({
    userId: c.userId?.toString(),
    tokens: c.fcmTokens ?? [],
    source: 'CUSTOMER' as const,
    ownerId: c._id.toString(),
    app: 'CUSTOMER' as const,
  }));
}

// Everyone who signs in to the CityCalls Field app: company technicians
// (tokens on their Employee record) and vendor staff (tokens on their User).
async function fieldAppRecipients(): Promise<Recipient[]> {
  const users = await UserModel.find(
    { role: { $in: FIELD_APP_ROLES }, status: 'ACTIVE' },
    { role: 1, fcmTokens: 1 }
  ).lean();
  const activeIds = users.map((u) => u._id);
  const employees = await EmployeeModel.find({ userId: { $in: activeIds } }, { userId: 1, fcmTokens: 1 }).lean();
  const byEmployee = new Set(employees.map((e) => e.userId.toString()));
  const out: Recipient[] = employees.map((e) => ({
    userId: e.userId.toString(),
    tokens: e.fcmTokens ?? [],
    source: 'EMPLOYEE' as const,
    ownerId: e._id.toString(),
    app: 'VENDOR' as const,
  }));
  for (const u of users) {
    if (byEmployee.has(u._id.toString()) || !VENDOR_USER_ROLES.includes(u.role)) continue;
    out.push({ userId: u._id.toString(), tokens: u.fcmTokens ?? [], source: 'USER', ownerId: u._id.toString(), app: 'VENDOR' });
  }
  return out;
}

async function recipientsFor(audience: PushAudience): Promise<Recipient[]> {
  const [customers, field] = await Promise.all([
    audience === 'VENDOR' ? Promise.resolve([]) : customerRecipients(),
    audience === 'CUSTOMER' ? Promise.resolve([]) : fieldAppRecipients(),
  ]);
  return [...customers, ...field];
}

function countTokens(list: Recipient[]) {
  const tokens = new Set(list.flatMap((r) => r.tokens));
  return { people: list.length, devices: tokens.size };
}

/** Whether Firebase is set up, and how many phones each app can reach. */
export async function getPushStatus() {
  const [customers, field] = await Promise.all([customerRecipients(), fieldAppRecipients()]);
  return {
    firebaseReady: isPushEnabled(),
    customerApp: countTokens(customers),
    vendorApp: countTokens(field),
  };
}

export async function createPushCampaign(input: CreatePushCampaignInput, actor: AccessTokenPayload) {
  const now = Date.now();
  const when = input.scheduledAt ? new Date(input.scheduledAt) : new Date(now);
  if (Number.isNaN(when.getTime())) throw new ValidationError([{ field: 'scheduledAt', code: 'INVALID_DATE', message: 'Pick a valid date and time' }]);
  if (when.getTime() > now + 1000 * 60 * 60 * 24 * 90) throw new ValidationError([{ field: 'scheduledAt', code: 'TOO_FAR', message: 'Schedule within the next 90 days' }]);
  const sendNow = when.getTime() <= now + 30_000;
  const firstAt = sendNow ? new Date(now) : when;
  if (input.id && await PushCampaignModel.exists({ _id: input.id })) {
    throw new ConflictError('This message was already saved. Refresh the page.', 'PUSH_CAMPAIGN_EXISTS');
  }

  // Daily: runs until the end of the chosen day, India time.
  const daily = input.repeat === 'DAILY';
  let repeatUntil: Date | undefined;
  if (daily) {
    repeatUntil = new Date(`${input.repeatUntil}T23:59:59.999+05:30`);
    if (Number.isNaN(repeatUntil.getTime())) {
      throw new ValidationError([{ field: 'repeatUntil', code: 'INVALID_DATE', message: 'Pick the last day to send' }]);
    }
    if (repeatUntil.getTime() < firstAt.getTime()) {
      throw new ValidationError([{ field: 'repeatUntil', code: 'BEFORE_START', message: 'The last day must be on or after the first send' }]);
    }
    if (repeatUntil.getTime() - firstAt.getTime() > MAX_REPEAT_DAYS * DAY_MS) {
      throw new ValidationError([{ field: 'repeatUntil', code: 'TOO_LONG', message: `Repeat for at most ${MAX_REPEAT_DAYS} days` }]);
    }
  }
  const title = input.title.trim();
  const body = input.body.trim();
  const extra = daily ? (input.variants ?? []).map((v) => ({ title: v.title.trim(), body: v.body.trim() })).filter((v) => v.title && v.body) : [];

  const id = input.id ? new Types.ObjectId(input.id) : new Types.ObjectId();
  const campaign = await PushCampaignModel.create({
    _id: id,
    title,
    body,
    imageUrl: input.imageUrl?.trim() || undefined,
    audience: input.audience,
    status: 'SCHEDULED',
    scheduledAt: firstAt,
    repeat: daily ? 'DAILY' : 'NONE',
    ...(daily ? {
      repeatUntil,
      dailyTime: input.dailyTime,
      messages: extra.length ? [{ title, body }, ...extra] : undefined,
      seriesId: id,
      occurrence: 1,
    } : {}),
    createdBy: actor.sub,
  });

  // Sent after the reply, so the admin's button doesn't wait on FCM.
  if (sendNow) void dispatchPushCampaign(campaign._id.toString());
  return campaign;
}

/** Puts the next day's copy of a daily message on the schedule, if the series isn't over. */
async function scheduleNextDay(campaign: IPushCampaign): Promise<void> {
  if (campaign.repeat !== 'DAILY' || !campaign.repeatUntil) return;
  const at = nextDailySendAt(campaign.scheduledAt, campaign.dailyTime);
  if (at.getTime() > campaign.repeatUntil.getTime()) return;
  const occurrence = (campaign.occurrence ?? 1) + 1;
  const rotation = campaign.messages?.length ? campaign.messages : [{ title: campaign.title, body: campaign.body }];
  const today = rotation[(occurrence - 1) % rotation.length];
  try {
    await PushCampaignModel.create({
      title: today.title,
      body: today.body,
      imageUrl: campaign.imageUrl,
      audience: campaign.audience,
      status: 'SCHEDULED',
      scheduledAt: at,
      repeat: 'DAILY',
      repeatUntil: campaign.repeatUntil,
      dailyTime: campaign.dailyTime,
      messages: campaign.messages?.length ? campaign.messages : undefined,
      seriesId: campaign.seriesId ?? campaign._id,
      occurrence,
      createdBy: campaign.createdBy,
    });
  } catch (error) {
    // Already scheduled by another server copy.
    if ((error as { code?: number }).code === 11000) return;
    throw error;
  }
}

export async function listPushCampaigns(params: { page: number; limit: number; status?: string }) {
  const filter: Record<string, unknown> = {};
  if (params.status) filter.status = params.status;
  const skip = (params.page - 1) * params.limit;
  const [items, total] = await Promise.all([
    PushCampaignModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(params.limit).populate('createdBy', 'name').lean(),
    PushCampaignModel.countDocuments(filter),
  ]);
  return { items, meta: buildPaginationMeta(params.page, params.limit, total) };
}

/** Stops a scheduled message (for a daily one, every day still to come). Sent ones stay on record. */
export async function cancelPushCampaign(id: string, actor: AccessTokenPayload) {
  const campaign = await PushCampaignModel.findOneAndUpdate(
    { _id: id, status: 'SCHEDULED' },
    { $set: { status: 'CANCELLED', cancelledAt: new Date(), cancelledBy: actor.sub } },
    { new: true }
  );
  if (campaign) return campaign;
  if (!(await PushCampaignModel.exists({ _id: id }))) throw new NotFoundError('Message not found');
  throw new ConflictError('Only a scheduled message can be cancelled', 'PUSH_CAMPAIGN_NOT_SCHEDULED');
}

async function dropDeadTokens(recipients: Recipient[], dead: Set<string>) {
  if (dead.size === 0) return;
  const tokens = [...dead];
  const owners = (source: Recipient['source']) => recipients
    .filter((r) => r.source === source && r.tokens.some((t) => dead.has(t)))
    .map((r) => r.ownerId);
  await Promise.all([
    CustomerModel.updateMany({ _id: { $in: owners('CUSTOMER') } }, { $pull: { fcmTokens: { $in: tokens } } }),
    EmployeeModel.updateMany({ _id: { $in: owners('EMPLOYEE') } }, { $pull: { fcmTokens: { $in: tokens } } }),
    UserModel.updateMany({ _id: { $in: owners('USER') } }, { $pull: { fcmTokens: { $in: tokens } } }),
  ]);
}

/** Sends one message. Safe to call twice: only one caller wins the SENDING claim. */
export async function dispatchPushCampaign(id: string): Promise<void> {
  const campaign = await PushCampaignModel.findOneAndUpdate(
    { _id: id, status: 'SCHEDULED' },
    { $set: { status: 'SENDING' } },
    { new: true }
  );
  if (!campaign) return;

  try {
    const recipients = await recipientsFor(campaign.audience);

    // In-app copy for everyone with an account, so the message is in their
    // notification list even if push is off on the phone.
    const now = new Date();
    const seen = new Set<string>();
    const docs = recipients
      .filter((r) => r.userId && !seen.has(`${r.app}:${r.userId}`) && seen.add(`${r.app}:${r.userId}`))
      .map((r) => ({
        triggerKey: BROADCAST_TRIGGER,
        channel: 'IN_APP' as const,
        audience: r.app,
        campaignId: campaign._id,
        recipientUserId: new Types.ObjectId(r.userId),
        subject: campaign.title,
        body: campaign.body,
        imageUrl: campaign.imageUrl,
        status: 'SENT' as const,
        sentAt: now,
      }));
    for (let i = 0; i < docs.length; i += 1000) {
      const saved = await NotificationModel.insertMany(docs.slice(i, i + 1000), { ordered: false });
      for (const n of saved) {
        emitNotificationNew(n.recipientUserId!.toString(), {
          notificationId: n._id.toString(), triggerKey: BROADCAST_TRIGGER, title: campaign.title, body: campaign.body,
        });
      }
    }

    const stats = { recipients: docs.length, devices: 0, delivered: 0, failed: 0 };
    let pushSkipped = false;
    if (!isPushEnabled()) {
      pushSkipped = true;
    } else {
      // One push per phone, per app (the two apps never share a token).
      const groups: Record<'CUSTOMER' | 'VENDOR', Set<string>> = { CUSTOMER: new Set(), VENDOR: new Set() };
      for (const r of recipients) r.tokens.forEach((t) => groups[r.app].add(t));
      const dead = new Set<string>();
      for (const app of ['CUSTOMER', 'VENDOR'] as const) {
        const tokens = [...groups[app]];
        if (tokens.length === 0) continue;
        stats.devices += tokens.length;
        const result = await sendPush({
          tokens,
          title: campaign.title,
          body: campaign.body,
          imageUrl: campaign.imageUrl,
          data: { triggerKey: BROADCAST_TRIGGER, campaignId: campaign._id.toString() },
        });
        stats.delivered += result.successCount;
        stats.failed += result.failureCount;
        result.invalidTokens.forEach((t) => dead.add(t));
      }
      await dropDeadTokens(recipients, dead);
    }

    await PushCampaignModel.updateOne(
      { _id: campaign._id },
      { $set: { status: 'SENT', sentAt: new Date(), stats, pushSkipped }, $unset: { lastError: 1 } }
    );
  } catch (error) {
    console.error(`[push-campaigns] send ${id} failed`, error);
    await PushCampaignModel.updateOne(
      { _id: campaign._id },
      { $set: { status: 'FAILED', lastError: (error instanceof Error ? error.message : 'Send failed').slice(0, 500) } }
    );
  }

  // A daily message keeps going even if today's send failed.
  await scheduleNextDay(campaign).catch((error) => console.error(`[push-campaigns] next day for ${id} failed`, error));
}

/** Called by the campaign scheduler every few seconds. */
export async function sendDuePushCampaigns(): Promise<number> {
  const due = await PushCampaignModel.find({ status: 'SCHEDULED', scheduledAt: { $lte: new Date() } })
    .sort({ scheduledAt: 1 }).limit(10).select('_id').lean();
  for (const c of due) await dispatchPushCampaign(c._id.toString());
  return due.length;
}
