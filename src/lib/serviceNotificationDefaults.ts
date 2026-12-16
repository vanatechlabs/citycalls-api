import { NotificationChannel } from '../modules/notifications/notificationTemplates.model';

// Used only when a row is absent. Existing admin edits and inactive rows win.
export const serviceNotificationDefaults: Record<string, Array<{
  channel: NotificationChannel; bodyTemplate: string; variables: string[];
}>> = {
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
