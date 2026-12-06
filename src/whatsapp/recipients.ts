import type { ContactSite } from '../core/types';
import type { JdContactLine } from '../storage/jd-contacts-store';
import type { WhatsAppStatus } from '../storage/whatsapp-outbox-store';

/** One number to message, with the newest job that held it. */
export interface Recipient {
  /** `+`, the country code, and the digits. */
  number: string;
  /** The job's site and ids (`linkedin` and a LinkedIn job's id or a LinkedIn post's id). */
  site: ContactSite;
  jobId: string;
  applicationId: string;
  title: string;
  company: string;
  /** The job's description: its full text when kept, else the record's excerpt, else empty. */
  description: string;
  descriptionSource: 'full' | 'excerpt' | 'none';
}

/** A number the messaging can reach: a `+` and 8 to 15 digits. A number kept with no country code (a toll-free line) gets none. */
const MESSAGEABLE = /^\+\d{8,15}$/;

export const isMessageable = (value: string): boolean => MESSAGEABLE.test(value);

/** Three groups of 3, 3, and 4 digits split by a space, dash, or dot, the first group possibly in brackets. */
const NORTH_AMERICAN_FORM = /^(?:\(\d{3}\)[ \xa0.-]?|\d{3}[ \xa0.-])\d{3}[ \xa0.-]\d{4}$/;

/**
 * Whether a number's country code was only assumed (it is "country unsure"), by how its job description wrote it (the contact line's
 * `text`): no `+`, no leading `0`, and written as ten digits in three groups of 3, 3, and 4 split by spaces, dashes, or dots, or
 * with the first group in brackets, the way a North American number is. Such a number is kept as an Indian one, but gets no
 * message by itself. Ten digits in this form never hold a country code, so one that starts `91` is unsure like any other: `917`
 * and `919` are area codes of New York and Raleigh.
 * - unsure: `650-555-0100`, `(650) 555-0100`, `(650)555-0100`, `650.555.0100`, `650 555 0100`, `917-555-0100`, `916 505 5501`;
 * - not unsure: no `text` (written exactly as kept), `+91 650 555 0100`, `+1 650 555 0100`, `(+91) 650-555-0100`, `0650 555 0100`,
 *   `91 650 555 0100`, `9820012345`, `98200 12345`, `9820 012 345`, `022-4000 1234`, `09820012345`.
 */
export function isCountryUnsure(written: string | undefined): boolean {
  const text = written?.trim() ?? '';
  if (text === '' || /^\(?\s*\+/.test(text)) return false;
  const digits = text.replace(/\D/g, '');
  if (digits.startsWith('0')) return false;
  return NORTH_AMERICAN_FORM.test(text);
}

/**
 * The numbers whose country is unsure on every line that holds them (`contacts`): one line that writes the number another way (a
 * second job that writes it `+91 650 555 0100`, or with no `text`) makes it sure.
 */
export function countryUnsureNumbers(contacts: readonly JdContactLine[]): Set<string> {
  const unsure = new Map<string, boolean>();
  for (const line of contacts) {
    if (line === null || typeof line !== 'object' || line.kind !== 'phone' || typeof line.value !== 'string') continue;
    const number = line.value.trim();
    unsure.set(number, (unsure.get(number) ?? true) && isCountryUnsure(line.text));
  }
  return new Set([...unsure].filter(([, isUnsure]) => isUnsure).map(([number]) => number));
}

/** A number whose message went out, may have, or is going, or that WhatsApp said is not on WhatsApp: never messaged again. */
const DONE: ReadonlySet<WhatsAppStatus> = new Set(['sent', 'unknown', 'sending', 'not_on_whatsapp']);

/**
 * The numbers to message: one per number found in a job description (or a LinkedIn post's fitting opening), in the order the Phones
 * page first found them, about the newest job that held it. Left out: a value that is not `+` and 8 to 15 digits, the owner's own
 * numbers (`own`, each already read through the phone rule: the profile's phone and WHATSAPP_TEST_NUMBER), and numbers already
 * messaged (or that may have been, or that WhatsApp does not know). A removed number is listed, as the Emails page lists a removed
 * address; the messaging passes it by. The description is the kept full text (`texts`, by `<site>:<jobId>`), else the record's
 * excerpt (`excerpts`), else empty. A number whose country is unsure (isCountryUnsure, on every line that holds it) is left out too.
 */
export function recipientsFrom(input: {
  contacts: readonly JdContactLine[];
  texts: ReadonlyMap<string, string>;
  excerpts: ReadonlyMap<string, string>;
  outbox: ReadonlyMap<string, { status: WhatsAppStatus }>;
  own?: ReadonlySet<string>;
}): Recipient[] {
  const unsure = countryUnsureNumbers(input.contacts);
  const latest = new Map<string, JdContactLine>();
  for (const line of input.contacts) {
    // A line of the file that is no object at all (`null`) is passed over, so it cannot fail the Phones list.
    if (line === null || typeof line !== 'object' || line.kind !== 'phone' || typeof line.value !== 'string') continue;
    const number = line.value.trim();
    if (!isMessageable(number) || input.own?.has(number) === true || unsure.has(number)) continue;
    const status = input.outbox.get(number)?.status;
    if (status !== undefined && DONE.has(status)) continue;
    const kept = latest.get(number);
    if (kept === undefined || Date.parse(line.at) > Date.parse(kept.at)) latest.set(number, line);
  }
  return [...latest.entries()].map(([number, line]): Recipient => {
    const full = input.texts.get(line.applicationId);
    const excerpt = input.excerpts.get(line.applicationId);
    return {
      number,
      site: line.site,
      jobId: line.jobId,
      applicationId: line.applicationId,
      title: line.title,
      company: line.company,
      description: full ?? excerpt ?? '',
      descriptionSource: full !== undefined ? 'full' : excerpt !== undefined ? 'excerpt' : 'none',
    };
  });
}
