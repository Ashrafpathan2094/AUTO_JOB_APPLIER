import { createTransport, type SendMailOptions, type Transporter } from 'nodemailer';
import type { OutboxEntry } from '../storage/email-outbox-store';

/** Who the emails are from: the owner's name, the Gmail address they are sent from, and the phone for the signature. */
export interface Sender {
  name: string;
  address: string;
  phone?: string;
}

/** The tool's own sign-off and signature (design: The signature): it never passes through the AI. */
export function signature(sender: Sender): string {
  const contact = [sender.phone?.trim(), sender.address.trim()].filter((part): part is string => part !== undefined && part !== '').join(' | ');
  return ['Best regards,', sender.name.trim(), contact].join('\n');
}

/**
 * The message for one email: from the owner's Gmail, to the address (to the owner for a test, marked as one), the body with the
 * signature, and the resume PDF attached.
 */
export function composeEmail(
  entry: Pick<OutboxEntry, 'address' | 'subject' | 'body'>,
  sender: Sender,
  resume: { path: string; filename: string },
  options: { test?: boolean } = {},
): SendMailOptions {
  const test = options.test === true;
  const body = `${entry.body.trim()}\n\n${signature(sender)}`;
  return {
    from: `"${sender.name.replace(/["\\\r\n]/g, '').trim()}" <${sender.address}>`,
    to: test ? sender.address : entry.address,
    subject: test ? `[Test] ${entry.subject}` : entry.subject,
    text: test ? `Test copy: this is the email the tool would send to ${entry.address}.\n\n${body}` : body,
    attachments: [{ filename: resume.filename, path: resume.path, contentType: 'application/pdf' }],
  };
}

/**
 * Gmail's SMTP server with the owner's address and app password (design: Sending): smtp.gmail.com, port 465, TLS. The spaces
 * Google shows inside an app password are not part of it.
 */
export function gmailTransport(address: string, appPassword: string): Transporter {
  return createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: address, pass: appPassword.replace(/\s+/g, '') } });
}
