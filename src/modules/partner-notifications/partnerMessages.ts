import { env } from '../../config/env';
import { serviceNotificationDefaults } from '../../lib/serviceNotificationDefaults';
import { isWhatsAppEnabled } from '../../lib/whatsappAdapter';
import { NotificationTemplateModel } from '../notifications/notificationTemplates.model';

// The five WhatsApp messages to a partner about their application: what each
// one is for, what fills its blanks, and whether it is ready to be sent.

export const PARTNER_EVENTS = [
  'PARTNER_APPLICATION_SUBMITTED',
  'PARTNER_APPLICATION_APPROVED',
  'PARTNER_APPLICATION_REJECTED',
  'PARTNER_DOCUMENTS_REQUIRED',
  'PARTNER_ACCOUNT_ACTIVATED',
] as const;
export type PartnerEvent = (typeof PARTNER_EVENTS)[number];
export const isPartnerEvent = (key: string): key is PartnerEvent => (PARTNER_EVENTS as readonly string[]).includes(key);

export type PartnerVariable = 'name' | 'applicationNo' | 'reason' | 'documents';

/** `params` = what {{1}}, {{2}}… stand for. The approved templates rely on this order. */
export const PARTNER_MESSAGES: Record<PartnerEvent, { title: string; sentWhen: string; params: PartnerVariable[] }> = {
  PARTNER_APPLICATION_SUBMITTED: { title: 'Application received', sentWhen: 'A partner sends their application', params: ['name', 'applicationNo'] },
  PARTNER_APPLICATION_APPROVED: { title: 'Application approved', sentWhen: 'The office approves the application', params: ['name', 'applicationNo'] },
  PARTNER_APPLICATION_REJECTED: { title: 'Application rejected', sentWhen: 'The office rejects the application', params: ['name', 'applicationNo', 'reason'] },
  PARTNER_DOCUMENTS_REQUIRED: { title: 'More documents needed', sentWhen: 'The office asks for more documents, each time', params: ['name', 'applicationNo', 'documents'] },
  PARTNER_ACCOUNT_ACTIVATED: { title: 'Account active', sentWhen: 'The partner can sign in to the Field app', params: ['name'] },
};

const MAX_LENGTH: Record<PartnerVariable, number> = { name: 60, applicationNo: 40, reason: 250, documents: 250 };
/** WhatsApp refuses an empty blank. */
const WHEN_EMPTY: Record<PartnerVariable, string> = { name: 'Partner', applicationNo: '-', reason: 'please contact our office', documents: 'please contact our office' };

// A reason is typed by staff, so identity and bank numbers are taken out here
// whatever was typed. Order matters: links first, then the longer patterns.
const HIDE: [RegExp, string][] = [
  [/(?:https?:\/\/|www\.)\S+/gi, '(link removed)'],
  [/[\w.+-]{2,}@[\w.-]{2,}/g, '(removed)'], // e-mail and UPI ids
  [/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/gi, '(number removed)'], // GSTIN, holds a PAN
  // No word boundary in front: people also type "PANABCDE1234F".
  [/[A-Z]{5}[\s-]?\d{4}[\s-]?[A-Z](?![A-Z\d])/gi, '(number removed)'], // PAN
  [/[A-Z]{4}0[A-Z\d]{6}(?![A-Z\d])/gi, '(number removed)'], // IFSC
  [/\p{Nd}(?:[\s._-]?\p{Nd}){8,}/gu, '(number removed)'], // 9 digits or more: Aadhaar, account, phone
];

/** Safe text for one blank: one line, no identity, bank or link data, not too long. */
export function cleanVariable(kind: PartnerVariable, value: string | undefined): string {
  let text = (value ?? '').normalize('NFKC').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s{2,}/g, ' ');
  // Our own number (letters, digits, dashes) must not be mistaken for a bank account.
  if (kind === 'applicationNo') text = text.replace(/[^\w/-]/g, '');
  else for (const [pattern, instead] of HIDE) text = text.replace(pattern, instead);
  text = text.replace(/\s{2,}/g, ' ').trim();
  // The template already ends the sentence.
  if (kind === 'reason' || kind === 'documents') text = text.replace(/[.\s]+$/, '');
  if (text.length > MAX_LENGTH[kind]) text = `${text.slice(0, MAX_LENGTH[kind] - 1).trimEnd()}…`;
  return text || WHEN_EMPTY[kind];
}

// READY only means "we know which campaign to use". Whether Meta approved the
// template is something AiSensy knows and we don't, so no screen may say it is.
export type MessageState = 'READY' | 'NO_CAMPAIGN' | 'SWITCHED_OFF' | 'WHATSAPP_OFF';
export interface MessageSetup { state: MessageState; campaignName?: string; source?: 'PANEL' | 'SERVER'; templateId?: string; text: string }

export const STATE_REASON: Record<Exclude<MessageState, 'READY'>, string> = {
  NO_CAMPAIGN: 'No AiSensy campaign name is saved for this message',
  SWITCHED_OFF: 'This message is switched off in Templates',
  WHATSAPP_OFF: 'WhatsApp sending is switched off on the server',
};

export async function messageSetups(events: readonly PartnerEvent[] = PARTNER_EVENTS): Promise<Map<PartnerEvent, MessageSetup>> {
  const rows = await NotificationTemplateModel.find({ channel: 'WHATSAPP', triggerKey: { $in: events } }).lean();
  return new Map(events.map((event) => {
    const row = rows.find((item) => item.triggerKey === event);
    const saved = row?.campaignName?.trim();
    const campaignName = saved || env.aisensy.partnerCampaigns[event]?.trim() || undefined;
    const state: MessageState = row && !row.active ? 'SWITCHED_OFF' : !campaignName ? 'NO_CAMPAIGN' : !isWhatsAppEnabled() ? 'WHATSAPP_OFF' : 'READY';
    const text = row?.bodyTemplate ?? serviceNotificationDefaults[event].find((item) => item.channel === 'WHATSAPP')!.bodyTemplate;
    return [event, { state, campaignName, source: saved ? 'PANEL' as const : campaignName ? 'SERVER' as const : undefined, templateId: row ? String(row._id) : undefined, text }];
  }));
}
