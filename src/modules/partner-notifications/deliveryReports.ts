import crypto from 'crypto';
import { env } from '../../config/env';
import { AppError, UnauthorizedError } from '../../lib/errors';
import { NotificationModel } from '../notifications/notificationTemplates.model';

// AiSensy tells us when a partner message was delivered, read or failed.
// Every call is signed: header X-AiSensy-Signature = HMAC-SHA256 of the body,
// in hex, with the secret set for the webhook. Unsigned calls change nothing.

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const ID_FIELDS = ['submitted_message_id', 'messageId', 'message_id', 'id'];

function checkSignature(body: Buffer, signature: string | undefined): void {
  const secret = env.aisensy.webhookSecret;
  if (!secret) throw new AppError(503, 'Delivery reports are not set up');
  const given = (signature ?? '').trim().toLowerCase();
  const expected = crypto.createHmac('sha256', secret).update(body).digest('hex');
  if (!/^[a-f0-9]{64}$/.test(given) || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given))) throw new UnauthorizedError('Invalid webhook signature');
}

/** The status and message ids in a report, wherever this version of the webhook puts them. */
function readReport(report: unknown): { status: string; ids: string[]; reason?: string } | null {
  if (!isRecord(report)) return null;
  const data = isRecord(report.data) ? report.data : report;
  const message = isRecord(data.message) ? data.message : data;
  const status = String(message.status ?? '').toUpperCase();
  const ids = ID_FIELDS.flatMap((field) => [message[field], data[field]]).filter((value): value is string => typeof value === 'string' && value.length > 0);
  const reason = [message.failure_reason, message.failureReason, message.error].find((value): value is string => typeof value === 'string');
  return ids.length && status ? { status, ids: [...new Set(ids)], reason } : null;
}

/**
 * `body` is the raw request when the route is mounted before the JSON parser,
 * else the parsed one, which is written out again for the check. AiSensy sends
 * compact JSON, so both give the same bytes; if they ever differ the report is
 * refused, never wrongly accepted.
 */
export async function recordDeliveryReport(body: unknown, signature: string | undefined): Promise<{ updated: boolean }> {
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body ?? {}));
  checkSignature(raw, signature);
  let parsed: unknown = body;
  if (Buffer.isBuffer(body)) { try { parsed = JSON.parse(body.toString('utf8')); } catch { return { updated: false }; } }
  const report = readReport(parsed);
  if (!report) return { updated: false };

  const now = new Date();
  const mine = { 'outbox.providerMessageId': { $in: report.ids } };
  // Reports can arrive late or in the wrong order: a message never goes back a step.
  const change = report.status === 'READ' ? { from: ['SENT', 'DELIVERED'], set: { status: 'READ', readAt: now } }
    : report.status === 'DELIVERED' ? { from: ['SENT'], set: { status: 'DELIVERED', 'outbox.deliveredAt': now } }
      : report.status === 'FAILED' ? { from: ['SENT'], set: { status: 'FAILED', failureReason: `WhatsApp could not deliver it${report.reason ? `: ${report.reason.replace(/\d{8,}/g, '••••').slice(0, 200)}` : ''}` } }
        : null;
  if (!change) return { updated: false };
  const result = await NotificationModel.updateOne({ ...mine, status: { $in: change.from } }, { $set: change.set });
  return { updated: result.modifiedCount > 0 };
}
