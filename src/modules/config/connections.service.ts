import { Schema, Types, model } from 'mongoose';
import { env } from '../../config/env';
import { logActivity } from '../../lib/auditLog';
import { ConflictError, ValidationError } from '../../lib/errors';
import { AccessTokenPayload } from '../../lib/jwt';
import { openSecret, sealSecret } from '../../lib/secretBox';
import { UserModel } from '../users/users.model';

// Keys and names of the outside services (WhatsApp, email, online payment, …),
// kept in the panel so nobody has to edit the server's .env file. A value
// saved here is used instead of the server's; an empty one falls back to it.
// The rest of the code keeps reading `env`: saved values are written into it.

type FieldType = 'text' | 'secret' | 'switch' | 'number' | 'url' | 'email' | 'upi';
interface Field { key: string; label: string; type: FieldType; help?: string }
interface Group { key: string; title: string; about: string; section: Record<string, unknown>; fields: Field[] }

const campaign = (key: string, label: string, help?: string): Field => ({ key, label, type: 'text', help });

export const CONNECTION_GROUPS: Group[] = [
  {
    key: 'whatsapp', title: 'WhatsApp (AiSensy)', section: env.aisensy as unknown as Record<string, unknown>,
    about: 'Campaign names must be exactly as they are written in AiSensy, and live there. Names of the partner messages are under “WhatsApp to partners”.',
    fields: [
      { key: 'enabled', label: 'Send WhatsApp messages', type: 'switch' },
      { key: 'apiKey', label: 'AiSensy API key', type: 'secret' },
      { key: 'senderName', label: 'Name used when the customer’s name is not known', type: 'text' },
      campaign('loginOtpCampaign', 'Campaign: sign-in code', 'Customers and partners sign in with this message. A wrong name stops new sign-ins.'),
      campaign('completionOtpCampaign', 'Campaign: code to finish a job'),
      campaign('serviceBookingCampaign', 'Campaign: booking received'),
      { key: 'serviceBookingMediaUrl', label: 'Picture for “booking received”', type: 'url' },
      campaign('quickBookingCampaign', 'Campaign: quick booking received'),
      { key: 'quickBookingMediaUrl', label: 'Picture for “quick booking received”', type: 'url' },
      campaign('contactEnquiryCampaign', 'Campaign: contact enquiry received'),
      { key: 'contactEnquiryMediaUrl', label: 'Picture for “contact enquiry received”', type: 'url' },
      campaign('festivalCampaign', 'Campaign: festival offer'),
      campaign('independenceDayCampaign', 'Campaign: Independence Day'),
      { key: 'webhookSecret', label: 'Secret of the delivery report webhook', type: 'secret', help: 'Needed for “Delivered” and “Read”.' },
    ],
  },
  {
    key: 'email', title: 'Email (SMTP)', section: env.smtp as unknown as Record<string, unknown>, about: 'The mailbox our emails are sent from.',
    fields: [
      { key: 'enabled', label: 'Send emails', type: 'switch' },
      { key: 'host', label: 'Mail server', type: 'text', help: 'For example smtp.gmail.com' },
      { key: 'port', label: 'Port', type: 'number', help: 'Usually 587 or 465' },
      { key: 'user', label: 'User name', type: 'text' },
      { key: 'pass', label: 'Password', type: 'secret' },
      { key: 'senderEmail', label: 'Sender address', type: 'email' },
    ],
  },
  {
    key: 'payments', title: 'Online payment (Razorpay)', section: env.razorpay as unknown as Record<string, unknown>,
    about: 'Key ID and key secret belong together: change both at the same time.',
    fields: [
      { key: 'keyId', label: 'Key ID', type: 'text' },
      { key: 'keySecret', label: 'Key secret', type: 'secret' },
      { key: 'webhookSecret', label: 'Webhook secret', type: 'secret' },
    ],
  },
  {
    key: 'collect', title: 'UPI for payment at the customer’s home', section: env.collect as unknown as Record<string, unknown>,
    about: 'Shown as a QR code in the partner app. A branch with its own UPI ID (Organisation → Branches) uses that one.',
    fields: [{ key: 'upiId', label: 'UPI ID', type: 'upi', help: 'For example name@bank' }],
  },
  {
    key: 'pictures', title: 'Picture storage (Cloudinary)', section: env.cloudinary as unknown as Record<string, unknown>,
    about: 'Pictures already uploaded stay where they are.',
    fields: [
      { key: 'enabled', label: 'Keep new pictures on Cloudinary', type: 'switch' },
      { key: 'cloudName', label: 'Cloud name', type: 'text' },
      { key: 'apiKey', label: 'API key', type: 'text' },
      { key: 'apiSecret', label: 'API secret', type: 'secret' },
    ],
  },
  {
    key: 'ai', title: 'AI', section: env.ai as unknown as Record<string, unknown>, about: 'Which AI does what is chosen under AI Settings.',
    fields: [
      { key: 'enabled', label: 'Use AI', type: 'switch' },
      { key: 'geminiApiKey', label: 'Gemini API key', type: 'secret' },
      { key: 'openaiApiKey', label: 'OpenAI API key', type: 'secret' },
    ],
  },
];

type Value = string | number | boolean;
interface ConnectionRecord {
  key: string;
  values: Record<string, Value>;
  sealed: Record<string, string>;
  version: number;
  updatedBy?: Types.ObjectId;
  updatedAt?: Date;
}
const connectionSchema = new Schema<ConnectionRecord>(
  {
    key: { type: String, required: true, unique: true },
    values: { type: Schema.Types.Mixed, default: {} },
    sealed: { type: Schema.Types.Mixed, default: {} },
    version: { type: Number, default: 1 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, minimize: false },
);
export const ConnectionModel = model<ConnectionRecord>('ConnectionSettings', connectionSchema);

/** What the server itself was started with. */
const serverValues = new Map(CONNECTION_GROUPS.map((group) => [group.key, Object.fromEntries(group.fields.map((f) => [f.key, group.section[f.key]]))]));
/** Fields that hold a value from the panel now. Only these are ever put back to the server's own. */
const fromPanel = new Set<string>();
let loadedAt = 0;

/** Puts the saved values to work (at start-up, after a change, and every minute for other server copies). */
export async function loadConnections(): Promise<void> {
  const saved = new Map((await ConnectionModel.find().lean<ConnectionRecord[]>()).map((row) => [row.key, row]));
  loadedAt = Date.now();
  for (const group of CONNECTION_GROUPS) {
    const row = saved.get(group.key);
    for (const field of group.fields) {
      const sealed = row?.sealed?.[field.key];
      const own = field.type === 'secret' ? (sealed ? openSecret(sealed) : null) : row?.values?.[field.key];
      const name = `${group.key}.${field.key}`;
      if (own !== null && own !== undefined) {
        group.section[field.key] = own;
        fromPanel.add(name);
      } else if (fromPanel.delete(name)) group.section[field.key] = serverValues.get(group.key)![field.key];
    }
  }
}

export async function refreshConnectionsIfStale(maxAgeMs = 60_000): Promise<void> {
  if (Date.now() - loadedAt >= maxAgeMs) await loadConnections();
}

const isSet = (value: unknown) => value !== undefined && value !== null && value !== '';

/** For the screen. A secret is never sent back, only whether there is one. */
export async function connectionsView() {
  const saved = new Map((await ConnectionModel.find().lean<ConnectionRecord[]>()).map((row) => [row.key, row]));
  const names = new Map((await UserModel.find({ _id: { $in: [...saved.values()].map((r) => r.updatedBy).filter(Boolean) } }).select('name').lean()).map((u) => [String(u._id), u.name]));
  return CONNECTION_GROUPS.map((group) => {
    const row = saved.get(group.key);
    return {
      key: group.key, title: group.title, about: group.about, version: row?.version ?? 0,
      updatedAt: row?.updatedAt ?? null, updatedByName: names.get(String(row?.updatedBy)) ?? null,
      fields: group.fields.map((field) => {
        const server = serverValues.get(group.key)![field.key];
        const secret = field.type === 'secret';
        const sealed = row?.sealed?.[field.key];
        const here = secret ? !!sealed : row?.values?.[field.key] !== undefined;
        return {
          ...field,
          source: here ? 'PANEL' as const : isSet(server) ? 'SERVER' as const : 'NONE' as const,
          value: secret ? null : (row?.values?.[field.key] ?? server ?? null),
          // The server's own secret changed: the saved key can't be read any more.
          unreadable: secret && !!sealed && openSecret(sealed) === null,
        };
      }),
    };
  });
}

function checked(field: Field, raw: unknown): Value {
  const refuse = (message: string) => new ValidationError([{ field: field.key, code: 'INVALID_VALUE', message: `${field.label}: ${message}` }]);
  if (field.type === 'switch') {
    if (typeof raw !== 'boolean') throw refuse('choose on or off');
    return raw;
  }
  if (field.type === 'number') {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw refuse('enter a number between 1 and 65535');
    return n;
  }
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text.length > 500 || /[\r\n\t]/.test(text)) throw refuse('is too long or has line breaks');
  if (field.type === 'url' && !/^https:\/\/\S+$/.test(text)) throw refuse('must be an https:// address');
  // A wrong one would send the customer's money to somebody else.
  if (field.type === 'upi' && !/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,63}$/.test(text)) throw refuse('must look like name@bank');
  if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw refuse('is not an email address');
  return text;
}

/** `null` or an empty text removes the saved value, so the server's own counts again. Fields left out stay. */
export async function saveConnection(key: string, input: { version: number; values: Record<string, unknown> }, actor: AccessTokenPayload) {
  const group = CONNECTION_GROUPS.find((g) => g.key === key);
  if (!group) throw new ValidationError([{ field: 'key', code: 'UNKNOWN_CONNECTION', message: 'Unknown connection' }]);
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  const log: Record<string, unknown> = {};
  for (const [name, raw] of Object.entries(input.values)) {
    const field = group.fields.find((f) => f.key === name);
    if (!field) throw new ValidationError([{ field: name, code: 'UNKNOWN_FIELD', message: `Unknown field ${name}` }]);
    const path = `${field.type === 'secret' ? 'sealed' : 'values'}.${field.key}`;
    if (raw === null || raw === '') {
      unset[path] = 1;
      log[field.key] = 'removed';
      continue;
    }
    const value = checked(field, raw);
    set[path] = field.type === 'secret' ? sealSecret(String(value)) : value;
    log[field.key] = field.type === 'secret' ? 'changed' : value;
  }
  if (!Object.keys(log).length) return connectionsView();

  const change = { $set: { ...set, updatedBy: actor.sub }, ...(Object.keys(unset).length ? { $unset: unset } : {}), $inc: { version: 1 } };
  const conflict = () => new ConflictError('Someone else changed these settings just now. Reload the page and make your change again.', 'SETTINGS_CHANGED');
  if (input.version === 0) {
    // The empty record first: $set with a dotted path needs its parent.
    await ConnectionModel.create({ key, values: {}, sealed: {}, version: 0 }).catch((error) => {
      if ((error as { code?: number }).code !== 11000) throw error;
    });
  }
  const saved = await ConnectionModel.findOneAndUpdate({ key, version: input.version }, change, { new: true }).lean();
  if (!saved) throw conflict();
  await logActivity({ entityType: 'CONNECTION', entityId: String(saved._id), user: actor, action: 'UPDATED', module: 'config', newValue: { connection: key, ...log }, sourceApp: 'CRM' });
  await loadConnections();
  return connectionsView();
}
