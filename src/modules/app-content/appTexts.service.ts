import { Types } from 'mongoose';
import { logActivity } from '../../lib/auditLog';
import { ValidationError } from '../../lib/errors';
import type { AccessTokenPayload } from '../../lib/jwt';
import { AppTextModel } from './appContent.model';
import { APP_TEXTS, AppTextEntry, TextApp } from './appTexts.registry';

const entries = Object.fromEntries(Object.entries(APP_TEXTS).map(([app, list]) => [app, new Map(list.map((entry) => [entry.key, entry]))])) as Record<TextApp, Map<string, AppTextEntry>>;

/** The texts the office changed, by key. The app shows its own text for every other key. */
export async function changedTexts(app: TextApp): Promise<Record<string, string>> {
  const rows = await AppTextModel.find({ app }).select('key value').lean();
  // A key that left the list means nothing to any app.
  return Object.fromEntries(rows.filter((row) => entries[app].has(row.key)).map((row) => [row.key, row.value]));
}

export async function listTexts(app: TextApp) {
  const changed = await changedTexts(app);
  return { app, texts: APP_TEXTS[app].map((entry) => ({ ...entry, value: changed[entry.key] ?? null })) };
}

/** Tidies one text the way the app draws it; throws a message for the person typing. */
function clean(entry: AppTextEntry, value: string): string {
  const refuse = (message: string) => { throw new ValidationError([{ field: `texts.${entry.key}`, code: 'INVALID', message: `${entry.label}: ${message}` }]); };
  // Tabs and other control characters look like nothing in the CRM and like boxes on phones.
  const lines = value.replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/[\s\u0000-\u001F\u007F]+/g, ' ').trim());
  const text = entry.kind === 'line' ? lines.join(' ').trim() : entry.kind === 'list' ? lines.filter(Boolean).join('\n') : lines.join('\n').trim();
  if (!text) refuse('write a text, or go back to the built-in one');
  if (text.length > entry.maxLength) refuse(`use at most ${entry.maxLength} characters`);
  // Answers may say "Profile > Devices"; anything that opens a tag is refused.
  if (/<|&#|&[a-z]+;/i.test(text)) refuse('plain text only, without <');
  if (entry.kind === 'list') {
    const choices = text.split('\n');
    if (choices.length > 12) refuse('at most 12 choices');
    if (choices.some((choice) => choice.length > 60)) refuse('at most 60 characters per choice');
    if (new Set(choices.map((choice) => choice.toLowerCase())).size !== choices.length) refuse('a choice is written twice');
  }
  return text;
}

/** null, or the app's own text typed again, goes back to the built-in text. */
export async function saveTexts(app: TextApp, input: Record<string, string | null>, actor: AccessTokenPayload) {
  const before = await changedTexts(app);
  const next: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(input)) {
    const entry = entries[app].get(key);
    if (!entry) throw new ValidationError([{ field: `texts.${key}`, code: 'UNKNOWN_TEXT', message: 'This text is not in the app' }]);
    const text = value === null ? null : clean(entry, value);
    next[key] = text === entry.builtIn ? null : text;
  }
  const changes = Object.entries(next).filter(([key, value]) => (before[key] ?? null) !== value);
  if (changes.length) {
    const reset = changes.flatMap(([key, value]) => (value === null ? [key] : []));
    if (reset.length) await AppTextModel.deleteMany({ app, key: { $in: reset } });
    const written = changes.flatMap(([key, value]) => (value === null ? [] : [{ key, value }]));
    if (written.length) await AppTextModel.bulkWrite(written.map(({ key, value }) => ({ updateOne: { filter: { app, key }, update: { $set: { value, updatedBy: new Types.ObjectId(actor.sub) } }, upsert: true } })));
    await logActivity({
      // Texts have no record of their own to point at, so the entry points at who changed them.
      entityType: app === 'customer' ? 'CUSTOMER_APP_TEXTS' : 'VENDOR_APP_TEXTS', entityId: actor.sub, user: actor, action: 'APP_TEXTS_UPDATED', module: 'marketing',
      oldValue: Object.fromEntries(changes.map(([key]) => [key, before[key] ?? null])), newValue: Object.fromEntries(changes),
    });
  }
  return listTexts(app);
}
