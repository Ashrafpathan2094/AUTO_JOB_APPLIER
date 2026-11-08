import { isPlainAddress } from '../core/jd-contacts';
import type { PortalId } from '../core/types';
import type { OutboxEntry } from '../storage/email-outbox-store';
import type { JdContactLine } from '../storage/jd-contacts-store';

/** One address to email, with the job it is written about. */
export interface Recipient {
  /** In lower case. */
  address: string;
  site: PortalId;
  jobId: string;
  applicationId: string;
  title: string;
  company: string;
  /** The job's description: its full text when kept, else the record's excerpt, else empty. */
  description: string;
  descriptionSource: 'full' | 'excerpt' | 'none';
}

/**
 * An address no one reads, or one that is not for applications, by its local part: no-reply, privacy, legal, abuse, security,
 * unsubscribe, postmaster, mailer-daemon, support, billing (with anything after a dot, plus, hyphen, or underscore).
 */
const ROLE_LOCAL = /^(no-?reply|do-?not-?reply|privacy|legal|abuse|security|unsubscribe|postmaster|mailer-daemon|support|billing)([._+-].*)?$/i;

export function isRoleAddress(address: string): boolean {
  return ROLE_LOCAL.test(address.split('@')[0] ?? '');
}

/** An address whose email went out, may have, or is going, or that Gmail refused for good: never emailed again. */
const DONE: ReadonlySet<OutboxEntry['status']> = new Set(['sent', 'unknown', 'sending', 'rejected']);

/**
 * The addresses to email (design: Recipients), in the order the Emails page first found them: one per address, about the
 * latest job that held it. Left out: anything but one plain address (a kept value holding two), role addresses, the owner's
 * own, and addresses already emailed (or whose send ended unknown, or that Gmail refused for good). The description is the
 * kept full text (`texts`, by `<site>:<jobId>`), else the record's excerpt (`excerpts`).
 */
export function recipientsFrom(input: {
  contacts: readonly JdContactLine[];
  texts: ReadonlyMap<string, string>;
  excerpts: ReadonlyMap<string, string>;
  outbox: ReadonlyMap<string, Pick<OutboxEntry, 'status'>>;
  ownAddress?: string;
}): Recipient[] {
  const own = input.ownAddress?.trim().toLowerCase();
  const latest = new Map<string, JdContactLine>();
  for (const line of input.contacts) {
    if (line.kind !== 'email' || typeof line.value !== 'string') continue;
    const address = line.value.trim().toLowerCase();
    if (!isPlainAddress(address) || address === own || isRoleAddress(address)) continue;
    const status = input.outbox.get(address)?.status;
    if (status !== undefined && DONE.has(status)) continue;
    const kept = latest.get(address);
    if (kept === undefined || Date.parse(line.at) > Date.parse(kept.at)) latest.set(address, line);
  }
  return [...latest.entries()].map(([address, line]) => {
    const full = input.texts.get(line.applicationId);
    const excerpt = input.excerpts.get(line.applicationId);
    const description = full ?? excerpt ?? '';
    return {
      address,
      site: line.site,
      jobId: line.jobId,
      applicationId: line.applicationId,
      title: line.title,
      company: line.company,
      description,
      descriptionSource: full !== undefined ? 'full' : excerpt !== undefined ? 'excerpt' : 'none',
    };
  });
}
