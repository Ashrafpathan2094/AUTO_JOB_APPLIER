import type { ContactSite, PortalId } from '../core/types';
import { writtenAsFound } from '../email/recipients';
import { isSiteId } from '../portals/sites';
import type { AddedAddress } from '../storage/added-emails-store';
import type { OutboxStatus } from '../storage/email-outbox-store';
import type { JdContactLine } from '../storage/jd-contacts-store';
import type { WhatsAppStatus } from '../storage/whatsapp-outbox-store';
import type { CsvCell } from './csv';

/**
 * A job whose description held the link or address, or the LinkedIn post that held it. Both carry site `linkedin`: a LinkedIn
 * job's application id is `linkedin:<numeric job id>` and has an application of its own, a post's is `linkedin:<post id>` and has none.
 */
export interface ContactJob {
  applicationId: string;
  title: string;
  company: string;
  site: ContactSite;
  /** True for a LinkedIn post (see `isLinkedInPost`); left out for a job, whose application has a detail page. */
  post?: true;
  /** For a LinkedIn post: the post's link and its author's name (masked), from the Posts store; left out when the post is not in it. */
  postUrl?: string;
  author?: string;
}

/** The post behind a contact of site `linkedin`, by the contact's application id (`linkedin:<post id>`). */
export type PostOrigins = ReadonlyMap<string, { url: string; author: string }>;

/** A LinkedIn job's application id: LinkedIn's numeric job id after `linkedin:`. A post's id is a `c` and 16 hex characters. */
const LINKEDIN_JOB_ID = /^linkedin:\d+$/;

/**
 * Whether a contact line of site `linkedin` is a post's rather than a job's. The id is looked up among the posts first; one
 * not found there (the Posts file lost or cleared) is still a post unless it has a job's numeric id.
 */
export function isLinkedInPost(applicationId: string, posts?: PostOrigins): boolean {
  return posts?.has(applicationId) === true || !LINKEDIN_JOB_ID.test(applicationId);
}

/** One link or address, with every job whose description held it (spec section 9). */
export interface ContactRow {
  value: string;
  kind: 'link' | 'email' | 'phone';
  /** For a link, the text a description showed for it, when one did; for a phone number, how a description wrote it, when that is not the value. */
  text: string | null;
  /** When the tool first found it, over the lines the query keeps. */
  firstSeenAt: string;
  sites: ContactSite[];
  jobs: ContactJob[];
  /**
   * For an email row, where the address stands in the Emails page's emailing: its outbox state, `waiting` when no email is
   * written for it yet, `needs_detail` for one added by hand with none written that lacks a detail the template asks for (or
   * whose email filled in cannot be sent), or null for an address that is never written to (a role address found in a job
   * description and not added by hand, the owner's own, or not one plain address). Link rows have none.
   */
  outreach?: OutboxStatus | 'waiting' | 'needs_detail' | null;
  /**
   * For an email row, what the owner typed when adding the address by hand (each null when left empty), or null for an address
   * not added by hand. Link rows have none.
   */
  added?: { name: string | null; company: string | null; role: string | null } | null;
  /**
   * For an email row, whether a job description on any site holds the address, whatever sites and days the query keeps: an
   * address added by hand whose jobs the site switch hides is still one a job description holds. Link rows have none.
   */
  foundToo?: boolean;
  /**
   * For an email row, whether the page writes to the address as one found in a job description (recipients.ts writtenAsFound):
   * a job description on any site holds it and it is not a no-reply or support kind of address. Deleted after being added by
   * hand, such an address stays listed and removed; a no-reply or support kind stays listed only as found, never written to.
   * Link rows have none.
   */
  writesAsFound?: boolean;
  /**
   * For a phone row, where the number stands in the Phones page's WhatsApp messaging: its outbox state, `waiting` when no message is
   * written for it yet, or null for a number that gets none (one kept with no country code, or the owner's own). Other rows have none.
   */
  state?: WhatsAppStatus | 'waiting' | null;
  /** For a phone row whose `state` is null, why it gets no message: the owner's own number, no country code, or a country that is unsure. */
  noMessage?: 'own' | 'no_country_code' | 'country_unsure';
}

export interface ContactsQuery {
  kind: 'link' | 'email' | 'phone';
  portals?: ReadonlySet<PortalId>;
  /** First seen on or after this day (YYYY-MM-DD, the dashboard's own days). */
  from?: string;
  to?: string;
  /** Lower case. Matched in the value, its text, its jobs' titles and companies, and an added address's name, company, and role. */
  search?: string;
  /**
   * Email rows only: `active` (the default) keeps every address but the removed ones, `removed` keeps only them, `all` keeps
   * every row.
   */
  state?: 'active' | 'removed' | 'all';
}

/**
 * The rows of the Links, Emails, or Phones page: one per value of the asked kind, with its jobs, newest first by when it was first
 * found. The site filter keeps lines of that site; the date range keeps values first found in it; the search matches the
 * value, its text, and its jobs' titles and companies. On the Emails page, each address added by hand (`added`) is a row too,
 * whatever sites the query asks for (it belongs to none), first seen when its newest line was written, its name, company, and
 * role matched by the search; an address also found in a job description is one row, with its jobs and `added` both. Each email
 * row says whether a job description on any site holds it (`foundToo`), and whether the page writes to it as found
 * (`writesAsFound`), whatever the query keeps.
 */
export function contactRows(
  lines: readonly JdContactLine[],
  query: ContactsQuery,
  dayKey: (iso: string) => string,
  added?: ReadonlyMap<string, AddedAddress>,
  posts?: PostOrigins,
): ContactRow[] {
  const groups = new Map<string, ContactRow & { firstTime: number }>();
  // Every address a job description held, on every site and day, in lower case.
  const foundAnywhere = new Set<string>();
  if (query.kind === 'email') {
    for (const line of lines) if (line.kind === 'email') foundAnywhere.add(line.value.trim().toLowerCase());
  }
  const timeOf = (at: string): number => {
    const time = Date.parse(at);
    return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
  };
  for (const line of lines) {
    if (line.kind !== query.kind) continue;
    // A LinkedIn post's line carries site `linkedin`, as a LinkedIn job's does, so the LinkedIn switch keeps both and another site's leaves them out.
    if (query.portals !== undefined && !(isSiteId(line.site) && query.portals.has(line.site))) continue;
    const time = Date.parse(line.at);
    let row = groups.get(line.value);
    if (row === undefined) {
      row = { value: line.value, kind: line.kind, text: line.text ?? null, firstSeenAt: line.at, sites: [], jobs: [], firstTime: timeOf(line.at) };
      if (line.kind === 'email') {
        row.added = null;
        row.foundToo = true;
        row.writesAsFound = writtenAsFound(foundAnywhere, line.value.trim().toLowerCase());
      }
      groups.set(line.value, row);
    } else if (!Number.isNaN(time) && time < row.firstTime) {
      row.firstTime = time;
      row.firstSeenAt = line.at;
    }
    if (row.text === null && line.text) row.text = line.text;
    if (!row.sites.includes(line.site)) row.sites.push(line.site);
    if (!row.jobs.some((job) => job.applicationId === line.applicationId)) {
      const isPost = line.site === 'linkedin' && isLinkedInPost(line.applicationId, posts);
      const post = isPost ? posts?.get(line.applicationId) : undefined;
      row.jobs.push({
        applicationId: line.applicationId,
        title: line.title,
        company: line.company,
        site: line.site,
        ...(isPost ? { post: true as const } : {}),
        ...(post === undefined ? {} : { postUrl: post.url, author: post.author }),
      });
    }
  }
  if (query.kind === 'email' && added !== undefined) {
    // Found addresses are kept in lower case, as added ones are; the index is in lower case too, so a line written otherwise
    // still meets the address added by hand.
    const byAddress = new Map([...groups.values()].map((row) => [row.value.trim().toLowerCase(), row]));
    for (const entry of added.values()) {
      const details = { name: entry.name ?? null, company: entry.company ?? null, role: entry.role ?? null };
      const row = byAddress.get(entry.address);
      if (row === undefined) {
        // No job of the sites asked for holds it; one of another site may.
        const foundToo = foundAnywhere.has(entry.address);
        const writesAsFound = writtenAsFound(foundAnywhere, entry.address);
        groups.set(entry.address, { value: entry.address, kind: 'email', text: null, firstSeenAt: entry.at, sites: [], jobs: [], added: details, foundToo, writesAsFound, firstTime: timeOf(entry.at) });
        continue;
      }
      row.added = details;
      // First seen: the earlier of the first job that held it and the address's line.
      if (timeOf(entry.at) < row.firstTime) {
        row.firstTime = timeOf(entry.at);
        row.firstSeenAt = entry.at;
      }
    }
  }
  let rows = [...groups.values()];
  if (query.from !== undefined || query.to !== undefined) {
    rows = rows.filter((row) => {
      const day = dayKey(row.firstSeenAt);
      return (query.from === undefined || day >= query.from) && (query.to === undefined || day <= query.to);
    });
  }
  if (query.search !== undefined) {
    const search = query.search;
    rows = rows.filter((row) =>
      [row.value, row.text ?? '', ...row.jobs.flatMap((job) => [job.title, job.company, job.author ?? '']), row.added?.name ?? '', row.added?.company ?? '', row.added?.role ?? ''].some((text) =>
        text.toLowerCase().includes(search),
      ),
    );
  }
  rows.sort((a, b) => b.firstTime - a.firstTime || a.value.localeCompare(b.value));
  return rows.map(({ firstTime: _firstTime, ...row }) => row);
}

/**
 * The Emails page's rows with each address's state in the emailing (`states`, as OutreachService.states gives them; an address
 * not in it reads null), kept by the query's `state` (an address waiting for a detail is in play). Link rows come back as they
 * are.
 */
export function withOutreachStates(rows: readonly ContactRow[], query: Pick<ContactsQuery, 'kind' | 'state'>, states: ReadonlyMap<string, OutboxStatus | 'waiting' | 'needs_detail'>): ContactRow[] {
  if (query.kind !== 'email') return [...rows];
  const state = query.state ?? 'active';
  const marked = rows.map((row) => ({ ...row, outreach: states.get(row.value.trim().toLowerCase()) ?? null }));
  if (state === 'all') return marked;
  return marked.filter((row) => (row.outreach === 'removed') === (state === 'removed'));
}

/**
 * The Phones page's rows with each number's state in the messaging (`states`, as WhatsAppService.states gives them; a number not in
 * it reads null), kept by the query's `state` as the email rows are: the removed ones are left out by default. Other rows come back
 * as they are.
 */
export function withMessageStates(
  rows: readonly ContactRow[],
  query: Pick<ContactsQuery, 'kind' | 'state'>,
  states: ReadonlyMap<string, WhatsAppStatus | 'waiting'>,
  reasons: ReadonlyMap<string, 'own' | 'no_country_code' | 'country_unsure'> = new Map(),
): ContactRow[] {
  if (query.kind !== 'phone') return [...rows];
  const state = query.state ?? 'active';
  const marked = rows.map((row) => {
    const mark = states.get(row.value.trim()) ?? null;
    const why = mark === null ? reasons.get(row.value.trim()) : undefined;
    return { ...row, state: mark, ...(why === undefined ? {} : { noMessage: why }) };
  });
  if (state === 'all') return marked;
  return marked.filter((row) => (row.state === 'removed') === (state === 'removed'));
}

/** The Links page's exported columns. */
export const CONTACTS_CSV_HEADER = ['value', 'text', 'jobs', 'first_seen', 'sites', 'titles', 'companies'] as const;
/** The Emails page's: the same, and where each address came from. */
export const EMAIL_CONTACTS_CSV_HEADER = [...CONTACTS_CSV_HEADER, 'source'] as const;
/** The Phones page's: the same as the Links page's, with the number and how it was written in the first two. */
export const PHONE_CONTACTS_CSV_HEADER = ['number', 'as_written', 'jobs', 'first_seen', 'sites', 'titles', 'companies'] as const;

/** The header of the page's CSV export, by the kind it lists. */
export const contactsCsvHeader = (kind: ContactsQuery['kind']): readonly string[] =>
  kind === 'email' ? EMAIL_CONTACTS_CSV_HEADER : kind === 'phone' ? PHONE_CONTACTS_CSV_HEADER : CONTACTS_CSV_HEADER;

const unique = (values: string[]): string[] => [...new Set(values.filter((value) => value !== ''))];

/** Where an address came from: a job description, the owner's hand, or both (a job description on any site, shown or not). */
function sourceOf(row: ContactRow): string {
  if (row.added === undefined || row.added === null) return 'job description';
  return row.foundToo === true || row.jobs.length > 0 ? 'both' : 'added by hand';
}

/**
 * One row of the page's CSV export, under contactsCsvHeader's columns: an email row ends with its source. An address added by
 * hand gives its role as a title and its company as a company.
 */
export function contactCsvRow(row: ContactRow): CsvCell[] {
  const cells: CsvCell[] = [
    row.value,
    row.text,
    row.jobs.length,
    row.firstSeenAt,
    row.sites.join('; '),
    unique([...row.jobs.map((job) => job.title), row.added?.role ?? '']).join('; '),
    unique([...row.jobs.map((job) => job.company), row.added?.company ?? '']).join('; '),
  ];
  return row.kind === 'email' ? [...cells, sourceOf(row)] : cells;
}
