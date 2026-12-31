import { NotificationChannel } from '../modules/notifications/notificationTemplates.model';

// Used only when a row is absent. Existing admin edits and inactive rows win.
// The WHATSAPP rows of PARTNER_… show the wording submitted to AiSensy
// (documents/whatsapp-partner-templates.md). WhatsApp sends its own approved
// text, so changing a row here doesn't change the message.
export const serviceNotificationDefaults: Record<string, Array<{
  channel: NotificationChannel; bodyTemplate: string; variables: string[]; subjectTemplate?: string;
}>> = {
  PARTNER_APPLICATION_SUBMITTED: [
    { channel: 'WHATSAPP', bodyTemplate: 'Hello {{name}}, we have received your CityCalls partner application. Your application number is {{applicationNo}}. Please keep it safe: you can use it to check the status in the CityCalls Field app. We will message you here once our team has checked your details.', variables: ['name', 'applicationNo'] },
    { channel: 'IN_APP', subjectTemplate: 'Application received', bodyTemplate: 'We have received your partner application {{applicationNo}}. Our team will check your details.', variables: ['applicationNo'] },
  ],
  PARTNER_APPLICATION_APPROVED: [
    { channel: 'WHATSAPP', bodyTemplate: 'Hello {{name}}, your CityCalls partner application {{applicationNo}} has been approved. We are setting up your account and will message you here when you can sign in.', variables: ['name', 'applicationNo'] },
    { channel: 'IN_APP', subjectTemplate: 'Application approved', bodyTemplate: 'Your partner application {{applicationNo}} has been approved.', variables: ['applicationNo'] },
  ],
  PARTNER_APPLICATION_REJECTED: [
    { channel: 'WHATSAPP', bodyTemplate: 'Hello {{name}}, we could not approve your CityCalls partner application {{applicationNo}}. Reason: {{reason}}. You can correct this and apply again in the CityCalls Field app, or contact our office if you have a question.', variables: ['name', 'applicationNo', 'reason'] },
    { channel: 'IN_APP', subjectTemplate: 'Application not approved', bodyTemplate: 'Your partner application {{applicationNo}} was not approved. Reason: {{reason}}.', variables: ['applicationNo', 'reason'] },
  ],
  PARTNER_DOCUMENTS_REQUIRED: [
    { channel: 'WHATSAPP', bodyTemplate: 'Hello {{name}}, we need a little more to finish checking your CityCalls partner application {{applicationNo}}. Still needed: {{documents}}. Please upload it in the CityCalls Field app. For your safety, do not send documents or bank details on WhatsApp.', variables: ['name', 'applicationNo', 'documents'] },
    { channel: 'IN_APP', subjectTemplate: 'Documents needed', bodyTemplate: 'Your partner application {{applicationNo}} still needs: {{documents}}.', variables: ['applicationNo', 'documents'] },
  ],
  PARTNER_ACCOUNT_ACTIVATED: [
    { channel: 'WHATSAPP', bodyTemplate: 'Hello {{name}}, your CityCalls partner account is now active. Open the CityCalls Field app and sign in with this mobile number to see your jobs. CityCalls staff will never ask you for your login code.', variables: ['name'] },
    { channel: 'IN_APP', subjectTemplate: 'Account active', bodyTemplate: 'Your CityCalls partner account is active. You can now receive jobs.', variables: [] },
  ],
  JOB_REJECTED: [
    { channel: 'IN_APP', bodyTemplate: 'Job {{number}} was turned down: {{reason}}. Please reassign it.', variables: ['number', 'reason'] },
    { channel: 'PUSH', bodyTemplate: 'Job {{number}} was turned down: {{reason}}. Please reassign it.', variables: ['number', 'reason'] },
  ],
  JOB_QUIT_REQUESTED: [
    { channel: 'IN_APP', subjectTemplate: 'Technician wants to drop a job', bodyTemplate: '{{name}} asked the office to take back job {{number}}: {{reason}}. Close or reassign it from the job page.', variables: ['name', 'number', 'reason'] },
    { channel: 'PUSH', subjectTemplate: 'Technician wants to drop a job', bodyTemplate: '{{name}} asked the office to take back job {{number}}: {{reason}}.', variables: ['name', 'number', 'reason'] },
  ],
  JOB_QUIT_APPROVED: [
    { channel: 'IN_APP', subjectTemplate: 'Job taken back', bodyTemplate: 'The office took back job {{number}}. You don\'t need to go. {{note}}', variables: ['number', 'note'] },
    { channel: 'PUSH', subjectTemplate: 'Job taken back', bodyTemplate: 'The office took back job {{number}}. You don\'t need to go. {{note}}', variables: ['number', 'note'] },
  ],
  JOB_QUIT_DECLINED: [
    { channel: 'IN_APP', subjectTemplate: 'Job stays with you', bodyTemplate: 'The office kept job {{number}} with you. {{note}}', variables: ['number', 'note'] },
    { channel: 'PUSH', subjectTemplate: 'Job stays with you', bodyTemplate: 'The office kept job {{number}} with you. {{note}}', variables: ['number', 'note'] },
  ],
  CASH_HANDOVER_RECEIVED: [
    { channel: 'IN_APP', subjectTemplate: 'Cash received by office', bodyTemplate: 'The office received {{amount}} cash from you ({{count}} bill(s)). Thank you!', variables: ['amount', 'count'] },
    { channel: 'PUSH', subjectTemplate: 'Cash received by office', bodyTemplate: 'The office received {{amount}} cash from you ({{count}} bill(s)).', variables: ['amount', 'count'] },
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
  // Customer app: one message per step of the booking (Push + in-app).
  SERVICE_REQUEST_TECHNICIAN_ASSIGNED: [
    { channel: 'IN_APP', subjectTemplate: 'Technician assigned', bodyTemplate: 'A CityCalls expert has been assigned to your booking {{number}}. We will let you know when they set off.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Technician assigned', bodyTemplate: 'A CityCalls expert has been assigned to your booking {{number}}. We will let you know when they set off.', variables: ['number'] },
  ],
  SERVICE_REQUEST_ACCEPTED: [
    { channel: 'IN_APP', subjectTemplate: 'Booking confirmed', bodyTemplate: 'Your technician has accepted booking {{number}} and will come in your chosen slot.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Booking confirmed', bodyTemplate: 'Your technician has accepted booking {{number}} and will come in your chosen slot.', variables: ['number'] },
  ],
  SERVICE_REQUEST_APPOINTMENT_SCHEDULED: [
    { channel: 'IN_APP', subjectTemplate: 'Visit scheduled', bodyTemplate: 'The visit for booking {{number}} is scheduled. Open the app to see the time.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Visit scheduled', bodyTemplate: 'The visit for booking {{number}} is scheduled. Open the app to see the time.', variables: ['number'] },
  ],
  SERVICE_REQUEST_RESCHEDULED: [
    { channel: 'IN_APP', subjectTemplate: 'Visit rescheduled', bodyTemplate: 'Booking {{number}} has a new visit time. Open the app to see it.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Visit rescheduled', bodyTemplate: 'Booking {{number}} has a new visit time. Open the app to see it.', variables: ['number'] },
  ],
  SERVICE_REQUEST_TECHNICIAN_EN_ROUTE: [
    { channel: 'IN_APP', subjectTemplate: 'Technician is on the way', bodyTemplate: 'Your technician has started driving to you for booking {{number}}. Track them live in the app.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Technician is on the way', bodyTemplate: 'Your technician has started driving to you for booking {{number}}. Track them live in the app.', variables: ['number'] },
  ],
  SERVICE_REQUEST_TECHNICIAN_ARRIVED: [
    { channel: 'IN_APP', subjectTemplate: 'Technician has arrived', bodyTemplate: 'Your technician has reached your address for booking {{number}}.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Technician has arrived', bodyTemplate: 'Your technician has reached your address for booking {{number}}.', variables: ['number'] },
  ],
  SERVICE_REQUEST_CUSTOMER_UNAVAILABLE: [
    { channel: 'IN_APP', subjectTemplate: 'We missed you', bodyTemplate: 'Your technician could not reach you for booking {{number}}. Call us or pick a new time in the app.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'We missed you', bodyTemplate: 'Your technician could not reach you for booking {{number}}. Call us or pick a new time in the app.', variables: ['number'] },
  ],
  SERVICE_REQUEST_INSPECTION_STARTED: [
    { channel: 'IN_APP', subjectTemplate: 'Inspection started', bodyTemplate: 'Your technician is checking the problem for booking {{number}}.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Inspection started', bodyTemplate: 'Your technician is checking the problem for booking {{number}}.', variables: ['number'] },
  ],
  SERVICE_REQUEST_INSPECTION_COMPLETED: [
    { channel: 'IN_APP', subjectTemplate: 'Inspection done', bodyTemplate: 'Inspection is finished for booking {{number}}. Your technician will share the next step shortly.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Inspection done', bodyTemplate: 'Inspection is finished for booking {{number}}. Your technician will share the next step shortly.', variables: ['number'] },
  ],
  ESTIMATE_SHARED: [
    { channel: 'IN_APP', subjectTemplate: 'Estimate ready: please approve', bodyTemplate: 'Estimate {{number}} of Rs {{total}} is ready. Open the app to approve it so work can start.', variables: ['number', 'total'] },
    { channel: 'PUSH', subjectTemplate: 'Estimate ready: please approve', bodyTemplate: 'Estimate {{number}} of Rs {{total}} is ready. Open the app to approve it so work can start.', variables: ['number', 'total'] },
  ],
  SERVICE_REQUEST_WORK_STARTED: [
    { channel: 'IN_APP', subjectTemplate: 'Work started', bodyTemplate: 'Your technician has started the repair for booking {{number}}.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Work started', bodyTemplate: 'Your technician has started the repair for booking {{number}}.', variables: ['number'] },
  ],
  SERVICE_REQUEST_PARTS_PENDING: [
    { channel: 'IN_APP', subjectTemplate: 'Waiting for a part', bodyTemplate: 'Booking {{number}} is waiting for a spare part. We will update you as soon as it arrives.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Waiting for a part', bodyTemplate: 'Booking {{number}} is waiting for a spare part. We will update you as soon as it arrives.', variables: ['number'] },
  ],
  SERVICE_REQUEST_ON_HOLD: [
    { channel: 'IN_APP', subjectTemplate: 'Work paused', bodyTemplate: 'Work on booking {{number}} is paused. Our team will get in touch with you.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Work paused', bodyTemplate: 'Work on booking {{number}} is paused. Our team will get in touch with you.', variables: ['number'] },
  ],
  SERVICE_REQUEST_CUSTOMER_CONFIRMATION_PENDING: [
    { channel: 'IN_APP', subjectTemplate: 'Please confirm the work', bodyTemplate: 'Work on booking {{number}} is done. Open the app to confirm it.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Please confirm the work', bodyTemplate: 'Work on booking {{number}} is done. Open the app to confirm it.', variables: ['number'] },
  ],
  PROFORMA_INVOICE_SHARED: [
    { channel: 'IN_APP', subjectTemplate: 'Your bill is ready', bodyTemplate: 'Bill {{number}} for your booking is ready. Open the app to review and pay.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Your bill is ready', bodyTemplate: 'Bill {{number}} for your booking is ready. Open the app to review and pay.', variables: ['number'] },
  ],
  INVOICE_GENERATED: [
    { channel: 'IN_APP', subjectTemplate: 'Invoice issued', bodyTemplate: 'Invoice {{number}} of Rs {{total}} has been issued for your booking.', variables: ['number', 'total'] },
    { channel: 'PUSH', subjectTemplate: 'Invoice issued', bodyTemplate: 'Invoice {{number}} of Rs {{total}} has been issued for your booking.', variables: ['number', 'total'] },
  ],
  PAYMENT_RECEIVED: [
    { channel: 'IN_APP', subjectTemplate: 'Payment received', bodyTemplate: 'We received Rs {{amount}} (receipt {{receiptNumber}}). Thank you for choosing CityCalls!', variables: ['amount', 'receiptNumber'] },
    { channel: 'PUSH', subjectTemplate: 'Payment received', bodyTemplate: 'We received Rs {{amount}} (receipt {{receiptNumber}}). Thank you for choosing CityCalls!', variables: ['amount', 'receiptNumber'] },
  ],
  SERVICE_REQUEST_CANCELLED: [
    { channel: 'IN_APP', subjectTemplate: 'Booking cancelled', bodyTemplate: 'Booking {{number}} has been cancelled. Need help? Contact CityCalls support from the app.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Booking cancelled', bodyTemplate: 'Booking {{number}} has been cancelled. Need help? Contact CityCalls support from the app.', variables: ['number'] },
  ],
  // Field/vendor app: what the customer or office did on the job.
  JOB_ESTIMATE_APPROVED: [
    { channel: 'IN_APP', subjectTemplate: 'Customer approved the estimate', bodyTemplate: 'The customer approved estimate {{estimateNumber}} (Rs {{total}}) for job {{number}}. You can start the work.', variables: ['number', 'estimateNumber', 'total'] },
    { channel: 'PUSH', subjectTemplate: 'Customer approved the estimate', bodyTemplate: 'The customer approved estimate {{estimateNumber}} (Rs {{total}}) for job {{number}}. You can start the work.', variables: ['number', 'estimateNumber', 'total'] },
  ],
  JOB_ESTIMATE_DECLINED: [
    { channel: 'IN_APP', subjectTemplate: 'Customer declined the estimate', bodyTemplate: 'The customer declined estimate {{estimateNumber}} for job {{number}}. Talk to them or the office before going ahead.', variables: ['number', 'estimateNumber'] },
    { channel: 'PUSH', subjectTemplate: 'Customer declined the estimate', bodyTemplate: 'The customer declined estimate {{estimateNumber}} for job {{number}}. Talk to them or the office before going ahead.', variables: ['number', 'estimateNumber'] },
  ],
  JOB_CANCELLED: [
    { channel: 'IN_APP', subjectTemplate: 'Job cancelled', bodyTemplate: 'Job {{number}} has been cancelled. {{reason}}', variables: ['number', 'reason'] },
    { channel: 'PUSH', subjectTemplate: 'Job cancelled', bodyTemplate: 'Job {{number}} has been cancelled. {{reason}}', variables: ['number', 'reason'] },
  ],
  JOB_RESCHEDULED: [
    { channel: 'IN_APP', subjectTemplate: 'Job rescheduled', bodyTemplate: 'Job {{number}} moved to {{date}} ({{slot}}).', variables: ['number', 'date', 'slot'] },
    { channel: 'PUSH', subjectTemplate: 'Job rescheduled', bodyTemplate: 'Job {{number}} moved to {{date}} ({{slot}}).', variables: ['number', 'date', 'slot'] },
  ],
  JOB_PAYMENT_RECEIVED: [
    { channel: 'IN_APP', subjectTemplate: 'Payment received', bodyTemplate: 'The customer paid Rs {{amount}} for job {{number}}.', variables: ['number', 'amount'] },
    { channel: 'PUSH', subjectTemplate: 'Payment received', bodyTemplate: 'The customer paid Rs {{amount}} for job {{number}}.', variables: ['number', 'amount'] },
  ],
  JOB_CUSTOMER_CONFIRMED: [
    { channel: 'IN_APP', subjectTemplate: 'Customer confirmed the work', bodyTemplate: 'The customer confirmed the work on job {{number}} is done.', variables: ['number'] },
    { channel: 'PUSH', subjectTemplate: 'Customer confirmed the work', bodyTemplate: 'The customer confirmed the work on job {{number}} is done.', variables: ['number'] },
  ],
};
