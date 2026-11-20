import type { PortalId } from '../core/types';
import type { OutboxStatus } from '../storage/email-outbox-store';
import type { JdContactLine } from '../storage/jd-contacts-store';
import type { CsvCell } from './csv';

/** A job whose description held the link or address. */
export interface ContactJob {
  applicationId: string;
  title: string;
  company: string;
  site: PortalId;
}

/** One link or address, with every job whose description held it (spec section 9). */
export interface ContactRow {
  value: string;
  kind: 'link' | 'email';
  /** For a link, the text a description showed for it, when one did. */
  text: string | null;
  /** When the tool first found it, over the lines the query keeps. */
  firstSeenAt: string;
  sites: PortalId[];
  jobs: ContactJob[];
  /**
   * For an email row, where the address stands in the Emails page's emailing: its outbox state, `waiting` when no email is
   * written for it yet, or null for an address that is never written to (a role address, the owner's own, or not one plain
   * address). Link rows have none.
   */
  outreach?: OutboxStatus | 'waiting' | null;
}

export interface ContactsQuery {
  kind: 'link' | 'email';
  portals?: ReadonlySet<PortalId>;
  /** First seen on or after this day (YYYY-MM-DD, the dashboard's own days). */
  from?: string;
  to?: string;
  /** Lower case. Matched in the value, its text, and its jobs' titles and companies. */
  search?: string;
  /**
   * Email rows only: `active` (the default) keeps every address but the removed ones, `removed` keeps only them, `all` keeps
   * every row.
   */
  state?: 'active' | 'removed' | 'all';
}

/**
 * The rows of the Links or Emails page: one per value of the asked kind, with its jobs, newest first by when it was first
 * found. The site filter keeps lines of that site; the date range keeps values first found in it; the search matches the
 * value, its text, and its jobs' titles and companies.
 */
export function contactRows(lines: readonly JdContactLine[], query: ContactsQuery, dayKey: (iso: string) => string): ContactRow[] {
  const groups = new Map<string, ContactRow & { firstTime: number }>();
  for (const line of lines) {
    if (line.kind !== query.kind) continue;
    if (query.portals !== undefined && !query.portals.has(line.site)) continue;
    const time = Date.parse(line.at);
    let row = groups.get(line.value);
    if (row === undefined) {
      row = { value: line.value, kind: line.kind, text: line.text ?? null, firstSeenAt: line.at, sites: [], jobs: [], firstTime: Number.isNaN(time) ? Number.POSITIVE_INFINITY : time };
      groups.set(line.value, row);
    } else if (!Number.isNaN(time) && time < row.firstTime) {
      row.firstTime = time;
      row.firstSeenAt = line.at;
    }
    if (row.text === null && line.text) row.text = line.text;
    if (!row.sites.includes(line.site)) row.sites.push(line.site);
    if (!row.jobs.some((job) => job.applicationId === line.applicationId)) {
      row.jobs.push({ applicationId: line.applicationId, title: line.title, company: line.company, site: line.site });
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
    rows = rows.filter((row) => [row.value, row.text ?? '', ...row.jobs.flatMap((job) => [job.title, job.company])].some((text) => text.toLowerCase().includes(search)));
  }
  rows.sort((a, b) => b.firstTime - a.firstTime || a.value.localeCompare(b.value));
  return rows.map(({ firstTime: _firstTime, ...row }) => row);
}

/**
 * The Emails page's rows with each address's state in the emailing (`states`, as OutreachService.states gives them; an address
 * not in it reads null), kept by the query's `state`. Link rows come back as they are.
 */
export function withOutreachStates(rows: readonly ContactRow[], query: Pick<ContactsQuery, 'kind' | 'state'>, states: ReadonlyMap<string, OutboxStatus | 'waiting'>): ContactRow[] {
  if (query.kind !== 'email') return [...rows];
  const state = query.state ?? 'active';
  const marked = rows.map((row) => ({ ...row, outreach: states.get(row.value.trim().toLowerCase()) ?? null }));
  if (state === 'all') return marked;
  return marked.filter((row) => (row.outreach === 'removed') === (state === 'removed'));
}

export const CONTACTS_CSV_HEADER = ['value', 'text', 'jobs', 'first_seen', 'sites', 'titles', 'companies'] as const;

const unique = (values: string[]): string[] => [...new Set(values.filter((value) => value !== ''))];

/** One row of the page's CSV export. */
export function contactCsvRow(row: ContactRow): CsvCell[] {
  return [
    row.value,
    row.text,
    row.jobs.length,
    row.firstSeenAt,
    row.sites.join('; '),
    unique(row.jobs.map((job) => job.title)).join('; '),
    unique(row.jobs.map((job) => job.company)).join('; '),
  ];
}
