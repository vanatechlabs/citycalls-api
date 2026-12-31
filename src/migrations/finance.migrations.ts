import { serviceNotificationDefaults } from '../lib/serviceNotificationDefaults';
import { NotificationTemplateModel } from '../modules/notifications/notificationTemplates.model';
import { PARTNER_EVENTS } from '../modules/partner-notifications/partnerMessages';
import type { Migration } from './runner';

/**
 * Puts the partner messages on the Templates page before the first one is
 * sent, so the office can enter the campaign names. Only missing rows are
 * added; a row someone has edited stays as it is.
 */
async function addPartnerMessageTemplates() {
  let added = 0;
  for (const triggerKey of PARTNER_EVENTS) {
    for (const row of serviceNotificationDefaults[triggerKey]) {
      const result = await NotificationTemplateModel.updateOne({ triggerKey, channel: row.channel }, { $setOnInsert: { ...row, triggerKey, active: true } }, { upsert: true });
      added += result.upsertedCount;
    }
  }
  return { added };
}

export const financeMigrations: Migration[] = [
  { id: '2026-12-31-partner-message-templates', description: 'Messages to partners about their application, on the Templates page', up: addPartnerMessageTemplates },
];
