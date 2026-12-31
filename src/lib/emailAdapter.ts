import nodemailer, { Transporter } from 'nodemailer';
import { env } from '../config/env';

// docs/14-integration-architecture.md §3: routes through the configured SMTP
// account when enabled; when disabled, the caller (notifications.ts) records
// SKIPPED_INTEGRATION_DISABLED rather than calling this at all — this module
// only concerns itself with "how to actually send," not the enabled/disabled
// decision, matching the adapter-selection pattern in docs/14 §1.
let transporter: Transporter | undefined;
let madeFor = '';

function getTransporter(): Transporter {
  // The mailbox can be changed in the panel while the server runs.
  const { host, port, user, pass } = env.smtp;
  const wanted = JSON.stringify([host, port, user, pass]);
  if (!transporter || madeFor !== wanted) {
    transporter?.close();
    madeFor = wanted;
    transporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.port === 465,
      auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
    });
  }
  return transporter;
}

export function isEmailEnabled(): boolean {
  return env.smtp.enabled && !!env.smtp.host;
}

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
}

export async function sendEmail(input: SendEmailInput): Promise<void> {
  await getTransporter().sendMail({
    from: env.smtp.senderEmail || 'no-reply@citycalls.local',
    to: input.to,
    subject: input.subject,
    html: input.html,
  });
}
