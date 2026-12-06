import { isPlainAddress } from '../core/jd-contacts';
import type { ContactSite } from '../core/types';
import type { AddedAddress } from '../storage/added-emails-store';
import type { OutboxEntry } from '../storage/email-outbox-store';
import type { JdContactLine } from '../storage/jd-contacts-store';

/**
 * One address to email: one found in a job description (`jd`), with the job it is written about, or one the owner added by hand
 * (`added`), with the company, role, and name typed with it and no job.
 */
export interface Recipient {
  /** In lower case. */
  address: string;
  source: 'jd' | 'added';
  /** The person's name, when the owner typed one with an added address. */
  name?: string;
  /** The job's site and ids (`linkedin` and a LinkedIn job's id or a LinkedIn post's id); an added address has none. */
  site?: ContactSite;
  jobId?: string;
  applicationId?: string;
  /** The job's title, or an added address's role (empty when none was typed). */
  title: string;
  /** The job's company, or an added address's company (empty when none was typed). */
  company: string;
  /** The job's description: its full text when kept, else the record's excerpt, else empty (always empty for an added address). */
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

/**
 * Whether the Emails page writes to `address` as one found in a job description (`found`: every address the job descriptions
 * held, in lower case): a job description holds it, and it is not a no-reply or support kind of address, since one of those
 * found is never written to on its own. The outreach's add and delete go by it, and so does the list's Delete confirmation.
 */
export const writtenAsFound = (found: ReadonlySet<string>, address: string): boolean => found.has(address) && !isRoleAddress(address);

/** An address whose email went out, may have, or is going, or that Gmail refused for good: never emailed again. */
const DONE: ReadonlySet<OutboxEntry['status']> = new Set(['sent', 'unknown', 'sending', 'rejected']);

/**
 * The addresses to email (design: Recipients): first the ones found in job descriptions, in the order the Emails page first
 * found them, one per address, about the latest job that held it; then the ones added by hand (`added`), in the order added.
 * An address both found and added is the added one. Left out, of both kinds: anything but one plain address (a kept value
 * holding two), the owner's own, and addresses already emailed (or whose send ended unknown, or that Gmail refused for good).
 * Of the found ones, role addresses too: one the owner typed in is theirs to write to, whatever its kind. A found address's
 * description is the kept full text (`texts`, by `<site>:<jobId>`), else the record's excerpt (`excerpts`); an added one has none.
 */
export function recipientsFrom(input: {
  contacts: readonly JdContactLine[];
  texts: ReadonlyMap<string, string>;
  excerpts: ReadonlyMap<string, string>;
  outbox: ReadonlyMap<string, Pick<OutboxEntry, 'status'>>;
  ownAddress?: string;
  added?: ReadonlyMap<string, AddedAddress>;
}): Recipient[] {
  const own = input.ownAddress?.trim().toLowerCase();
  const mayEmail = (address: string): boolean => {
    if (!isPlainAddress(address) || address === own) return false;
    const status = input.outbox.get(address)?.status;
    return status === undefined || !DONE.has(status);
  };
  const added = new Map<string, AddedAddress>();
  for (const entry of input.added?.values() ?? []) added.set(entry.address.trim().toLowerCase(), entry);
  const latest = new Map<string, JdContactLine>();
  for (const line of input.contacts) {
    // A line of the file that is no object at all (`null`) is passed over, so it cannot fail the Emails list.
    if (line === null || typeof line !== 'object' || line.kind !== 'email' || typeof line.value !== 'string') continue;
    const address = line.value.trim().toLowerCase();
    if (added.has(address) || isRoleAddress(address) || !mayEmail(address)) continue;
    const kept = latest.get(address);
    if (kept === undefined || Date.parse(line.at) > Date.parse(kept.at)) latest.set(address, line);
  }
  const found = [...latest.entries()].map(([address, line]): Recipient => {
    const full = input.texts.get(line.applicationId);
    const excerpt = input.excerpts.get(line.applicationId);
    const description = full ?? excerpt ?? '';
    return {
      address,
      source: 'jd',
      site: line.site,
      jobId: line.jobId,
      applicationId: line.applicationId,
      title: line.title,
      company: line.company,
      description,
      descriptionSource: full !== undefined ? 'full' : excerpt !== undefined ? 'excerpt' : 'none',
    };
  });
  const byHand = [...added.entries()]
    .filter(([address]) => mayEmail(address))
    .map(([address, entry]): Recipient => ({
      address,
      source: 'added',
      ...(entry.name ? { name: entry.name } : {}),
      title: entry.role ?? '',
      company: entry.company ?? '',
      description: '',
      descriptionSource: 'none',
    }));
  return [...found, ...byHand];
}
