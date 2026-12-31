import { FilterQuery, Types } from 'mongoose';
import { buildPaginationMeta } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { ConflictError, NotFoundError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { trigger } from '../../lib/notifications';
import { isWhatsAppEnabled, normalizeWhatsAppDestination, sendWhatsApp, WhatsAppSendError } from '../../lib/whatsappAdapter';
import { env } from '../../config/env';
import { INotification, NotificationModel, NotificationStatus } from '../notifications/notificationTemplates.model';
import { cleanVariable, isPartnerEvent, messageSetups, MessageSetup, PARTNER_EVENTS, PARTNER_MESSAGES, PartnerEvent, PartnerVariable, STATE_REASON } from './partnerMessages';

// WhatsApp + in-app messages about a partner's application. notifyPartner only
// writes the message down; the scheduler sends it a few seconds later. So an
// approval never waits for AiSensy, never fails because of it, and a restart
// in between loses nothing.

export { PARTNER_EVENTS } from './partnerMessages';
export type { PartnerEvent } from './partnerMessages';

export interface PartnerEventInput {
  event: PartnerEvent;
  /** The application (VendorSignup / PartnerApplication) or vendor this is about. */
  applicationId: string;
  mobile: string;
  name: string;
  userId?: string;
  /** Rejection reason or the documents still needed. Never ID or bank numbers. */
  note?: string;
  applicationNo?: string;
  /** Makes a repeat of the same event count as new (e.g. a second document request). */
  attempt?: string | number;
}

const MINUTE = 60_000;
/** Waits before the 2nd, 3rd, 4th and 5th try. */
const WAITS = [1, 5, 30, 120].map((minutes) => minutes * MINUTE);
export const MAX_TRIES = WAITS.length + 1;
const SENDING_FOR = 2 * MINUTE;
const NO_ANSWER = 'No clear answer from AiSensy, so it may have been sent. Check there before sending again.';

const isDuplicateKey = (error: unknown) => (error as { code?: number }).code === 11000;
const maskMobile = (mobile?: string) => (mobile ? `••••••${mobile.slice(-4)}` : '');
const fill = (text: string, values: Partial<Record<string, string>>) => text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '');
const statusFor = (setup: MessageSetup): NotificationStatus =>
  setup.state === 'READY' ? 'PENDING' : setup.state === 'WHATSAPP_OFF' ? 'SKIPPED_INTEGRATION_DISABLED' : 'NOT_CONFIGURED';

function problemWithMobile(mobile: string): string | undefined {
  try { normalizeWhatsAppDestination(mobile); return undefined; } catch { return 'The mobile number is not valid'; }
}

/** Writes the message down once per application and event. Never throws: a message problem must not undo an approval. */
export async function notifyPartner(input: PartnerEventInput): Promise<void> {
  try {
    const { params } = PARTNER_MESSAGES[input.event];
    const values: Record<PartnerVariable, string> = {
      name: cleanVariable('name', input.name),
      applicationNo: cleanVariable('applicationNo', input.applicationNo),
      reason: cleanVariable('reason', input.note),
      documents: cleanVariable('documents', input.note),
    };
    const setup = (await messageSetups([input.event])).get(input.event)!;
    const badMobile = problemWithMobile(input.mobile);
    const status = badMobile ? 'FAILED' : statusFor(setup);
    try {
      await NotificationModel.create({
        templateId: setup.templateId, triggerKey: input.event, channel: 'WHATSAPP', audience: 'VENDOR',
        recipientMobile: input.mobile, body: fill(setup.text, values), status,
        failureReason: badMobile ?? (setup.state === 'READY' ? undefined : STATE_REASON[setup.state]),
        outbox: {
          dedupeKey: [input.event, input.applicationId, input.attempt ?? 1].join(':'),
          applicationId: input.applicationId, applicationNo: input.applicationNo, recipientName: values.name,
          params: params.map((key) => values[key]), campaignName: setup.campaignName,
          triesLeft: MAX_TRIES, ...(status === 'PENDING' ? { nextTryAt: new Date() } : {}),
        },
      });
    } catch (error) {
      if (isDuplicateKey(error)) return; // already written down: a double click, or two servers
      throw error;
    }
    if (input.userId) void trigger(input.event, { recipient: { userId: input.userId }, variables: values, channels: ['IN_APP'] });
  } catch (error) {
    console.error(`[partner-messages] ${input.event} for application ${input.applicationId} could not be recorded`, error);
  }
}

// ─── Sending ────────────────────────────────────────────────────────────────

/** What went wrong, short, without phone numbers. */
function shortReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : 'Could not send';
  const said = /"(?:errorMessage|message)"\s*:\s*"([^"]+)"/.exec(raw)?.[1];
  return (said ? `AiSensy: ${said}` : raw).replace(/\d{8,}/g, '••••').slice(0, 300);
}

const messageIdOf = (response: unknown): string | undefined => {
  const id = (response as { submitted_message_id?: unknown } | null)?.submitted_message_id;
  return typeof id === 'string' && id.trim() ? id.trim() : undefined;
};

type Message = INotification & { _id: Types.ObjectId };

/** One server copy takes the message; the others don't see it any more. */
const takeNext = (now: Date) => NotificationModel.findOneAndUpdate(
  { status: 'PENDING', 'outbox.nextTryAt': { $lte: now }, 'outbox.lockedUntil': null },
  { $set: { 'outbox.lockedUntil': new Date(now.getTime() + SENDING_FOR) }, $inc: { retryCount: 1, 'outbox.triesLeft': -1 } },
  { new: true, sort: { 'outbox.nextTryAt': 1 } },
) as Promise<Message | null>;

async function finish(message: Message, status: NotificationStatus, more: { set?: Record<string, unknown>; error?: string; nextTryAt?: Date }) {
  await NotificationModel.updateOne({ _id: message._id, 'outbox.lockedUntil': message.outbox!.lockedUntil }, {
    $set: { status, ...(more.error ? { failureReason: more.error } : {}), ...(more.nextTryAt ? { 'outbox.nextTryAt': more.nextTryAt } : {}), ...more.set },
    $unset: { 'outbox.lockedUntil': 1, ...(more.nextTryAt ? {} : { 'outbox.nextTryAt': 1 }), ...(more.error ? {} : { failureReason: 1 }) },
    $push: { 'outbox.tries': { at: new Date(), sent: status === 'SENT', ...(more.error ? { error: more.error } : {}) } },
  });
}

async function deliver(message: Message): Promise<void> {
  const outbox = message.outbox!;
  const setup = (await messageSetups([message.triggerKey as PartnerEvent])).get(message.triggerKey as PartnerEvent)!;
  // The setting may have changed since the message was written down.
  if (setup.state !== 'READY') return finish(message, statusFor(setup), { error: STATE_REASON[setup.state] });
  let response: unknown;
  try {
    ({ response } = await sendWhatsApp({ to: message.recipientMobile!, campaignName: setup.campaignName!, userName: outbox.recipientName, variables: outbox.params, source: 'partner-application' }));
  } catch (error) {
    const outcome = error instanceof WhatsAppSendError ? error.outcome : 'REFUSED';
    if (outcome === 'UNKNOWN') return finish(message, 'FAILED', { error: NO_ANSWER });
    const wait = WAITS[MAX_TRIES - outbox.triesLeft - 1];
    if (outcome === 'TRY_LATER' && outbox.triesLeft > 0 && wait) return finish(message, 'PENDING', { error: shortReason(error), nextTryAt: new Date(Date.now() + wait) });
    return finish(message, 'FAILED', { error: shortReason(error) });
  }
  // Outside the try: a database problem here must not count as "not sent".
  await finish(message, 'SENT', { set: { sentAt: new Date(), 'outbox.campaignName': setup.campaignName, 'outbox.providerMessageId': messageIdOf(response) } });
}

/** Sends what is due. Called every few seconds by the campaign scheduler. */
export async function sendDuePartnerMessages(limit = 10): Promise<number> {
  const now = new Date();
  // A server stopped in the middle of sending. It may have gone out, so a
  // person decides; sending it again by itself could send it twice.
  await NotificationModel.updateMany({ status: 'PENDING', 'outbox.lockedUntil': { $lt: now } }, {
    $set: { status: 'FAILED', failureReason: NO_ANSWER }, $unset: { 'outbox.lockedUntil': 1, 'outbox.nextTryAt': 1 },
    $push: { 'outbox.tries': { at: now, sent: false, error: NO_ANSWER } },
  });
  const taken: Message[] = [];
  while (taken.length < limit) {
    const message = await takeNext(now);
    if (!message) break;
    taken.push(message);
  }
  // Together, so a slow answer doesn't hold up the scheduler's other work.
  await Promise.all(taken.map((message) => deliver(message).catch((error) => console.error(`[partner-messages] ${String(message._id)} could not be finished`, error))));
  return taken.length;
}

// ─── Notifications → Templates ──────────────────────────────────────────────

export interface MessageLogFilters { event?: PartnerEvent; status?: NotificationStatus; q?: string; page: number; limit: number }

const CAN_SEND_AGAIN: NotificationStatus[] = ['FAILED', 'NOT_CONFIGURED', 'SKIPPED_INTEGRATION_DISABLED'];
const OURS = { channel: 'WHATSAPP', triggerKey: { $in: PARTNER_EVENTS }, outbox: { $exists: true } } as const;

/** One card per message: is it set up, and how have the last ones gone. */
export async function partnerMessageOverview() {
  const [setups, counts] = await Promise.all([
    messageSetups(),
    NotificationModel.aggregate<{ _id: { event: string; status: NotificationStatus }; n: number }>([{ $match: { ...OURS, triggerKey: { $in: [...PARTNER_EVENTS] } } }, { $group: { _id: { event: '$triggerKey', status: '$status' }, n: { $sum: 1 } } }]),
  ]);
  return {
    whatsAppOn: isWhatsAppEnabled(),
    deliveryReportsOn: !!env.aisensy.webhookSecret,
    messages: PARTNER_EVENTS.map((event) => ({
      event, ...PARTNER_MESSAGES[event], ...setups.get(event)!,
      counts: Object.fromEntries(counts.filter((row) => row._id.event === event).map((row) => [row._id.status, row.n])),
    })),
  };
}

const toLogRow = (row: Pick<INotification, 'triggerKey' | 'status' | 'recipientMobile' | 'retryCount' | 'failureReason' | 'createdAt' | 'sentAt' | 'readAt' | 'outbox' | 'body'> & { _id: unknown }) => ({
  id: String(row._id), event: row.triggerKey, title: isPartnerEvent(row.triggerKey) ? PARTNER_MESSAGES[row.triggerKey].title : row.triggerKey,
  status: row.status, name: row.outbox?.recipientName, mobile: maskMobile(row.recipientMobile), applicationNo: row.outbox?.applicationNo,
  text: row.body, campaignName: row.outbox?.campaignName, tries: row.retryCount, history: row.outbox?.tries ?? [], error: row.failureReason,
  createdAt: row.createdAt, sentAt: row.sentAt, deliveredAt: row.outbox?.deliveredAt, readAt: row.readAt, nextTryAt: row.outbox?.nextTryAt,
  canSendAgain: CAN_SEND_AGAIN.includes(row.status),
});

export async function partnerMessageLog({ event, status, q, page, limit }: MessageLogFilters) {
  const filter: FilterQuery<INotification> = { ...OURS, ...(event ? { triggerKey: event } : {}), ...(status ? { status } : {}) };
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ 'outbox.recipientName': rx }, { 'outbox.applicationNo': rx }, ...(/^\d{4,}$/.test(q) ? [{ recipientMobile: new RegExp(`${q}$`) }] : [])];
  }
  const [rows, total] = await Promise.all([
    NotificationModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    NotificationModel.countDocuments(filter),
  ]);
  return { items: rows.map(toLogRow), meta: buildPaginationMeta(page, limit, total) };
}

/** "Send again": puts a message that didn't go out back in the queue. */
export async function sendPartnerMessageAgain(id: string, actor: AccessTokenPayload) {
  const message = await NotificationModel.findOne({ ...OURS, _id: id }).lean();
  if (!message) throw new NotFoundError('Message not found');
  const problem = problemWithMobile(message.recipientMobile ?? '');
  if (problem) throw new ConflictError(problem, 'INVALID_MOBILE');
  const setup = (await messageSetups([message.triggerKey as PartnerEvent])).get(message.triggerKey as PartnerEvent)!;
  if (setup.state !== 'READY') throw new ConflictError(`${STATE_REASON[setup.state]}. Set that up first.`, 'MESSAGE_NOT_CONFIGURED');
  const queued = await NotificationModel.findOneAndUpdate({ _id: id, status: { $in: CAN_SEND_AGAIN } },
    { $set: { status: 'PENDING', 'outbox.nextTryAt': new Date(), 'outbox.triesLeft': MAX_TRIES }, $unset: { failureReason: 1, 'outbox.lockedUntil': 1 } }, { new: true }).lean();
  if (!queued) throw new ConflictError('This message is already on its way or was sent', 'MESSAGE_NOT_RETRYABLE');
  await logActivity({ entityType: 'NOTIFICATION', entityId: id, user: actor, action: 'SEND_AGAIN', module: 'notifications', oldValue: { status: message.status, reason: message.failureReason }, newValue: { event: message.triggerKey, applicationNo: message.outbox?.applicationNo } });
  return toLogRow(queued);
}
