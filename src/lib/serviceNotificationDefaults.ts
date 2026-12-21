import { NotificationChannel } from '../modules/notifications/notificationTemplates.model';

// Used only when a row is absent. Existing admin edits and inactive rows win.
export const serviceNotificationDefaults: Record<string, Array<{
  channel: NotificationChannel; bodyTemplate: string; variables: string[];
}>> = {
  JOB_REJECTED: [
    { channel: 'IN_APP', bodyTemplate: 'Job {{number}} was turned down: {{reason}}. Please reassign it.', variables: ['number', 'reason'] },
    { channel: 'PUSH', bodyTemplate: 'Job {{number}} was turned down: {{reason}}. Please reassign it.', variables: ['number', 'reason'] },
  ],
  JOB_NOT_ACCEPTED: [
    { channel: 'IN_APP', bodyTemplate: 'Job {{number}} was not accepted within {{minutes}} minutes and is back for dispatch.', variables: ['number', 'minutes'] },
    { channel: 'PUSH', bodyTemplate: 'Job {{number}} was not accepted within {{minutes}} minutes and is back for dispatch.', variables: ['number', 'minutes'] },
  ],
  VENDOR_INVOICE_APPROVED: [
    { channel: 'IN_APP', bodyTemplate: 'Your invoice {{number}} was approved. You will receive {{amount}}.', variables: ['number', 'amount'] },
    { channel: 'PUSH', bodyTemplate: 'Your invoice {{number}} was approved. You will receive {{amount}}.', variables: ['number', 'amount'] },
  ],
  VENDOR_PAYOUT_PAID: [
    { channel: 'IN_APP', bodyTemplate: 'Payout {{number}} of {{amount}} has been sent. UTR {{utr}}.', variables: ['number', 'amount', 'utr'] },
    { channel: 'PUSH', bodyTemplate: 'Payout {{number}} of {{amount}} has been sent. UTR {{utr}}.', variables: ['number', 'amount', 'utr'] },
  ],
  ESTIMATE_CONFIRMED: [
    { channel: 'IN_APP', bodyTemplate: 'Repair estimate {{number}} of Rs {{total}} for your booking is confirmed. Work starts now.', variables: ['number', 'total'] },
    { channel: 'PUSH', bodyTemplate: 'Repair estimate {{number}} of Rs {{total}} for your booking is confirmed. Work starts now.', variables: ['number', 'total'] },
  ],
  SERVICE_REQUEST_CREATED: [
    { channel: 'WHATSAPP', bodyTemplate: 'Your service booking {{number}} has been received.', variables: ['firstName', 'serviceName', 'problem', 'slot', 'number'] },
    { channel: 'IN_APP', bodyTemplate: 'Your service booking {{number}} has been received.', variables: ['number'] },
    { channel: 'PUSH', bodyTemplate: 'Your service booking {{number}} has been received.', variables: ['number'] },
  ],
  GATE_INVITE_SHARED: [
    { channel: 'IN_APP', bodyTemplate: 'A society entry invite was shared for booking {{number}}.', variables: ['number'] },
    { channel: 'PUSH', bodyTemplate: 'A society entry invite was shared for booking {{number}}.', variables: ['number'] },
  ],
  TECHNICIAN_NEARBY: [
    { channel: 'IN_APP', bodyTemplate: 'Your technician is {{distance}} away for booking {{number}}. Please be ready.', variables: ['number', 'distance'] },
    { channel: 'PUSH', bodyTemplate: 'Your technician is {{distance}} away for booking {{number}}. Please be ready.', variables: ['number', 'distance'] },
  ],
  GATE_INVITE_CLEARED: [
    { channel: 'IN_APP', bodyTemplate: 'Your technician for booking {{number}} changed. Revoke the old Mygate invite and share a new one.', variables: ['number'] },
    { channel: 'PUSH', bodyTemplate: 'Your technician for booking {{number}} changed. Revoke the old Mygate invite and share a new one.', variables: ['number'] },
  ],
  GATE_TECHNICIAN_AT_GATE: [
    { channel: 'IN_APP', bodyTemplate: 'Your technician is at the society gate for booking {{number}}.', variables: ['number'] },
    { channel: 'PUSH', bodyTemplate: 'Your technician is at the society gate for booking {{number}}.', variables: ['number'] },
  ],
  GATE_ENTRY_BLOCKED: [
    { channel: 'IN_APP', bodyTemplate: 'Your technician needs gate access for booking {{number}}.', variables: ['number'] },
    { channel: 'PUSH', bodyTemplate: 'Your technician needs gate access for booking {{number}}.', variables: ['number'] },
  ],
  SERVICE_COMPLETION_OTP: [
    { channel: 'WHATSAPP', bodyTemplate: 'Completion confirmation code for {{number}}: {{otp}}', variables: ['otp'] },
  ],
  SERVICE_REQUEST_SERVICE_COMPLETED: [
    { channel: 'IN_APP', bodyTemplate: 'Service {{number}} has been completed.', variables: ['number'] },
    { channel: 'PUSH', bodyTemplate: 'Service {{number}} has been completed.', variables: ['number'] },
  ],
  SERVICE_REQUEST_CLOSED: [
    { channel: 'IN_APP', bodyTemplate: 'Service {{number}} has been closed. Thank you!', variables: ['number'] },
    { channel: 'PUSH', bodyTemplate: 'Service {{number}} has been closed. Thank you!', variables: ['number'] },
  ],
};
