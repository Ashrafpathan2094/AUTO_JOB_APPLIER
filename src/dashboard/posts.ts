import { redactContacts } from '../core/contacts';
import { askedCommentOf } from '../matching/post-scanner';
import type { OutboxStatus } from '../storage/email-outbox-store';
import type { CommentLine, CommentResult } from '../storage/linkedin-comments-store';
import type { PostLine, PostOpening } from '../storage/linkedin-posts-store';
import type { CsvCell } from './csv';

/**
 * How a post's address stands in the emailing: its outbox state, `queued` (on the Emails page, no email written yet),
 * `not_listed` (handed over, but the Emails page leaves it out: a no-reply or support address), `waiting` (fits, not handed
 * over), or none.
 */
export type PostEmailState = OutboxStatus | 'waiting' | 'queued' | 'not_listed' | null;

/** The opening of a post that stands for it on the Posts page. */
export interface PostBest {
  score: number;
  summary: string;
  /** True when the score was made from an earlier resume text than the one the AI reads now. */
  stale: boolean;
  fits: boolean;
  why: PostOpening['why'] | null;
  location: string | null;
  workMode: PostOpening['workMode'] | null;
  limit: string | null;
  role: string | null;
  company: string | null;
}

/** What a posts run did about the comment a post asks for: the newest line of the post's id, else of its text. */
export interface PostComment {
  result: CommentResult;
  at: string;
  /** The words written. */
  text: string;
  detail: string | null;
}

/** The newest comment line of each post id and of each post text (a repost carries the text under another id). */
export interface CommentIndex {
  byPost: ReadonlyMap<string, CommentLine>;
  byText: ReadonlyMap<string, CommentLine>;
}

/** Each post's and each text's newest line; the lines come oldest first, as the file holds them. */
export function indexComments(lines: readonly CommentLine[]): CommentIndex {
  const byPost = new Map<string, CommentLine>();
  const byText = new Map<string, CommentLine>();
  for (const line of lines) {
    byPost.set(line.postId, line);
    byText.set(line.textHash, line);
  }
  return { byPost, byText };
}

export interface PostEmail {
  address: string;
  state: PostEmailState;
  /** True when the run handed this address to the Emails page. */
  queued: boolean;
}

/** One post as the Posts page lists it. Every text is masked as the dashboard masks any text it sends; the addresses are listed in `emails`. */
export interface PostRow {
  id: string;
  url: string;
  /** When the run read the post. */
  readAt: string;
  /** How long ago LinkedIn says it was posted, as it shows it. */
  age: string;
  postedAt: string | null;
  author: { name: string; headline: string | null; url: string | null };
  search: string;
  /** The first 160 characters of the masked text, white space collapsed. */
  excerpt: string;
  job: 'job' | 'not_job' | 'unscored';
  unscoredWhy: string | null;
  openings: number;
  best: PostBest | null;
  emails: PostEmail[];
  links: number;
  emailed: boolean;
  /** True when an opening of the post fits and names an address the post holds: what a run counts as `with an address`. */
  withAddress: boolean;
  /** True for a line a dry run wrote. */
  dryRun: boolean;
  /** The words a fitting opening asks people to write in a comment, masked; null when none does. */
  asks: string | null;
  /** The comment line a run kept for the post (by its id, else its text); null when none. */
  comment: PostComment | null;
}

export const POST_VIEWS = ['jobs', 'all', 'fit', 'address', 'emailed', 'not_job', 'comment'] as const;
export type PostView = (typeof POST_VIEWS)[number];
export const POST_SORT_KEYS = ['readAt', 'score'] as const;

export interface PostsQuery {
  view: PostView;
  /** Lower case. Matched in the masked text, the author, the roles, the companies, the search line, and the addresses. */
  search?: string;
  scoreMin?: number;
  scoreMax?: number;
  /** True keeps the posts with a score, false the ones with none. */
  scored?: boolean;
  /** Read on or after this day (the dashboard's own days). */
  from?: string;
  to?: string;
  sort: (typeof POST_SORT_KEYS)[number];
  dir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

export interface PostCounts {
  jobs: number;
  all: number;
  fit: number;
  address: number;
  emailed: number;
  notJob: number;
  comment: number;
}

/** A row with the line it was made from, which the export reads the links from. */
export interface PostEntry {
  row: PostRow;
  line: PostLine;
}

const EXCERPT_CHARS = 160;

/** The outbox states that are an email's own; `waiting` and `needs_detail` say only that the page would write to the address. */
const OUTBOX_STATES: readonly string[] = ['draft', 'skipped', 'sending', 'sent', 'failed', 'rejected', 'unknown', 'removed'];

const isStale = (line: PostLine, resumeHash: string | null): boolean => resumeHash !== null && line.resumeHash !== resumeHash;

const maskedOrNull = (value: string | undefined): string | null => (value === undefined || value === '' ? null : redactContacts(value));

/** The address an opening says to apply through, when the post has it. */
const addressOf = (line: PostLine, opening: PostOpening): string | null =>
  opening.emailRef === undefined ? null : (line.emails[opening.emailRef - 1] ?? null);

const linkOf = (line: PostLine, opening: PostOpening): string | null =>
  opening.linkRef === undefined ? null : (line.links[opening.linkRef - 1]?.value ?? null);

/** The opening that stands for the post: a fitting one first, then the highest score, then the first listed. */
function bestOpening(openings: readonly PostOpening[]): PostOpening | undefined {
  let best: PostOpening | undefined;
  for (const opening of openings) {
    if (best === undefined || Number(opening.fits) > Number(best.fits) || (opening.fits === best.fits && opening.score > best.score)) best = opening;
  }
  return best;
}

function bestOf(line: PostLine, resumeHash: string | null): PostBest | null {
  if ('unscored' in line.verdict) return null;
  const opening = bestOpening(line.verdict.openings);
  if (opening === undefined) return null;
  return {
    score: Math.round(Math.max(0, Math.min(100, opening.score))),
    summary: redactContacts(opening.summary),
    stale: isStale(line, resumeHash),
    fits: opening.fits,
    why: opening.why ?? null,
    location: maskedOrNull(opening.location),
    workMode: opening.workMode ?? null,
    limit: maskedOrNull(opening.limit),
    role: maskedOrNull(opening.role),
    company: maskedOrNull(opening.company),
  };
}

/**
 * Each address of the post with where it stands in the emailing; `outbox` is keyed by address in lower case. The Emails page's own
 * `waiting` and `needs_detail` mean it lists the address and will write to it, which reads as Ready. With `listing`, an address the
 * run handed over that the Emails page does not list reads `not_listed`.
 */
function emailsOf(line: PostLine, outbox: ReadonlyMap<string, string>, listing: boolean): PostEmail[] {
  const queued = new Set(line.queued.map((address) => address.toLowerCase()));
  const fitting = new Set<string>();
  if (!('unscored' in line.verdict)) {
    for (const opening of line.verdict.openings) {
      const address = opening.fits ? addressOf(line, opening) : null;
      if (address !== null) fitting.add(address.toLowerCase());
    }
  }
  return line.emails.map((address) => {
    const key = address.toLowerCase();
    const own = outbox.get(key);
    let state: PostEmailState = null;
    if (own !== undefined && OUTBOX_STATES.includes(own)) state = own as OutboxStatus;
    else if (own === 'waiting' || own === 'needs_detail') state = 'queued';
    else if (queued.has(key)) state = listing ? 'not_listed' : 'queued';
    else if (fitting.has(key)) state = 'waiting';
    return { address, state, queued: queued.has(key) };
  });
}

/** True when some fitting opening of the post names an address the post holds. */
const hasFittingAddress = (line: PostLine): boolean =>
  !('unscored' in line.verdict) && line.verdict.openings.some((opening) => opening.fits && addressOf(line, opening) !== null);

function commentOf(line: PostLine, comments: CommentIndex): PostComment | null {
  const found = comments.byPost.get(line.id) ?? comments.byText.get(line.textHash);
  if (found === undefined) return null;
  return { result: found.result, at: found.at, text: redactContacts(found.text), detail: maskedOrNull(found.detail) };
}

function rowOf(line: PostLine, outbox: ReadonlyMap<string, string>, resumeHash: string | null, listing: boolean, comments: CommentIndex): PostRow {
  const verdict = line.verdict;
  const asked = askedCommentOf(verdict);
  const emails = emailsOf(line, outbox, listing);
  return {
    id: line.id,
    url: line.url,
    readAt: line.at,
    age: line.age,
    postedAt: line.postedAt ?? null,
    author: { name: redactContacts(line.author.name), headline: maskedOrNull(line.author.headline), url: line.author.url ?? null },
    search: redactContacts(line.search),
    excerpt: Array.from(redactContacts(line.text).replace(/\s+/g, ' ').trim()).slice(0, EXCERPT_CHARS).join(''),
    job: 'unscored' in verdict ? 'unscored' : verdict.job ? 'job' : 'not_job',
    unscoredWhy: 'unscored' in verdict ? redactContacts(verdict.unscored) : null,
    openings: 'unscored' in verdict ? 0 : verdict.openings.length,
    best: bestOf(line, resumeHash),
    emails,
    links: line.links.length,
    emailed: emails.some((email) => email.state === 'sent'),
    withAddress: hasFittingAddress(line),
    dryRun: line.dryRun === true,
    asks: asked === undefined ? null : redactContacts(asked),
    comment: commentOf(line, comments),
  };
}

/** Each post's newest line, in the order the posts first appeared. */
function newestPerPost(lines: readonly PostLine[]): PostLine[] {
  const latest = new Map<string, PostLine>();
  for (const line of lines) latest.set(line.id, line);
  return [...latest.values()];
}

/** The outbox as `emails` reads it: addresses in lower case. */
const lowerKeys = (outbox: ReadonlyMap<string, string>): Map<string, string> => new Map([...outbox].map(([address, state]) => [address.trim().toLowerCase(), state]));

const inView = (row: PostRow, view: PostView): boolean => {
  switch (view) {
    case 'jobs':
      return row.job === 'job';
    case 'all':
      return true;
    case 'fit':
      return row.job === 'job' && row.best?.fits === true;
    case 'address':
      return row.job === 'job' && row.withAddress;
    case 'emailed':
      return row.emailed;
    case 'not_job':
      return row.job === 'not_job';
    case 'comment':
      return row.job === 'job' && row.asks !== null;
  }
};

function matchesFilters(entry: PostEntry, query: PostsQuery, dayKey: (iso: string) => string): boolean {
  const { row, line } = entry;
  if (query.from !== undefined || query.to !== undefined) {
    const day = dayKey(row.readAt);
    if ((query.from !== undefined && day < query.from) || (query.to !== undefined && day > query.to)) return false;
  }
  const score = row.best?.score;
  if (query.scored !== undefined && (score !== undefined) !== query.scored) return false;
  if (query.scoreMin !== undefined && (score === undefined || score < query.scoreMin)) return false;
  if (query.scoreMax !== undefined && (score === undefined || score > query.scoreMax)) return false;
  if (query.search !== undefined) {
    const openings = 'unscored' in line.verdict ? [] : line.verdict.openings.flatMap((opening) => [opening.role ?? '', opening.company ?? '']);
    const texts = [redactContacts(line.text), row.author.name, row.author.headline ?? '', row.search, ...openings.map(redactContacts), ...line.emails];
    if (!texts.some((text) => text.toLowerCase().includes(query.search as string))) return false;
  }
  return true;
}

/**
 * The Posts page's rows: each post's newest line, kept by the query's filters (date read, score, search), counted per view, then
 * kept by the view and sorted. A score is the best opening's, and a post with none sorts after the ones with one whichever way
 * the sort runs. `outbox` is each address's own state in the emailing (as the outreach service gives them, with `listing` false
 * when there is no outreach service); `resumeHash` only marks scores from an earlier resume and is never sent.
 */
export function postRows(
  lines: readonly PostLine[],
  outbox: ReadonlyMap<string, string>,
  resumeHash: string | null,
  query: PostsQuery,
  dayKey: (iso: string) => string,
  listing: boolean,
  comments: CommentIndex,
): { entries: PostEntry[]; counts: PostCounts } {
  const states = lowerKeys(outbox);
  const matching = newestPerPost(lines)
    .map((line): PostEntry => ({ row: rowOf(line, states, resumeHash, listing, comments), line }))
    .filter((entry) => matchesFilters(entry, query, dayKey));
  const counts: PostCounts = {
    jobs: matching.filter((entry) => inView(entry.row, 'jobs')).length,
    all: matching.length,
    fit: matching.filter((entry) => inView(entry.row, 'fit')).length,
    address: matching.filter((entry) => inView(entry.row, 'address')).length,
    emailed: matching.filter((entry) => inView(entry.row, 'emailed')).length,
    notJob: matching.filter((entry) => inView(entry.row, 'not_job')).length,
    comment: matching.filter((entry) => inView(entry.row, 'comment')).length,
  };
  const timeOf = (iso: string): number => {
    const time = Date.parse(iso);
    return Number.isNaN(time) ? 0 : time;
  };
  const sign = query.dir === 'asc' ? 1 : -1;
  const entries = matching
    .filter((entry) => inView(entry.row, query.view))
    .sort((a, b) => {
      if (query.sort === 'score') {
        const scoreA = a.row.best?.score;
        const scoreB = b.row.best?.score;
        if (scoreA === undefined && scoreB !== undefined) return 1;
        if (scoreB === undefined && scoreA !== undefined) return -1;
        if (scoreA !== undefined && scoreB !== undefined && scoreA !== scoreB) return sign * (scoreA - scoreB);
      }
      return sign * (timeOf(a.row.readAt) - timeOf(b.row.readAt)) || a.row.id.localeCompare(b.row.id);
    });
  return { entries, counts };
}

/** The Posts page's exported columns. */
export const POSTS_CSV_HEADER = [
  'id',
  'url',
  'read_at',
  'posted',
  'author',
  'headline',
  'search',
  'verdict',
  'openings',
  'score',
  'fits',
  'role',
  'company',
  'location',
  'work_mode',
  'limit',
  'summary',
  'from_earlier_resume',
  'addresses',
  'address_states',
  'links',
  'emailed',
  'excerpt',
  'asks_comment',
  'comment_result',
  'comment_at',
] as const;

/** One row of the page's export, under POSTS_CSV_HEADER's columns. */
export function postCsvRow({ row, line }: PostEntry): CsvCell[] {
  const verdict = row.job === 'job' ? 'job post' : row.job === 'not_job' ? 'not a job' : 'not scored';
  return [
    row.id,
    row.url,
    row.readAt,
    row.postedAt ?? row.age,
    row.author.name,
    row.author.headline,
    row.search,
    row.unscoredWhy === null ? verdict : `${verdict}: ${row.unscoredWhy}`,
    row.openings,
    row.best?.score ?? null,
    row.best === null ? null : row.best.fits,
    row.best?.role ?? null,
    row.best?.company ?? null,
    row.best?.location ?? null,
    row.best?.workMode ?? null,
    row.best?.limit ?? null,
    row.best?.summary ?? null,
    row.best === null ? null : row.best.stale,
    row.emails.map((email) => email.address).join('; '),
    row.emails.map((email) => email.state ?? '').join('; '),
    line.links.map((link) => link.value).join('; '),
    row.emailed,
    row.excerpt,
    row.asks,
    row.comment?.result ?? null,
    row.comment?.at ?? null,
  ];
}

/** One opening as the detail panel shows it: the address and the link it says to apply through are resolved. */
export interface PostOpeningView {
  role: string | null;
  company: string | null;
  location: string | null;
  workMode: PostOpening['workMode'] | null;
  limit: string | null;
  applyHow: PostOpening['applyHow'];
  email: string | null;
  link: string | null;
  score: number;
  summary: string;
  met: string[];
  gaps: string[];
  fits: boolean;
  why: PostOpening['why'] | null;
}

/** The row's fields, but with the openings and the links themselves in place of their counts. */
export interface PostDetail extends Omit<PostRow, 'openings' | 'links'> {
  /** The post's text with addresses and phone numbers masked. */
  text: string;
  provider: string | null;
  model: string | null;
  openings: PostOpeningView[];
  links: Array<{ value: string; text: string | null }>;
}

/** The post as the detail panel shows it: its row, the masked text, every opening, and the links. */
export function postDetail(
  line: PostLine,
  outbox: ReadonlyMap<string, string>,
  resumeHash: string | null,
  listing: boolean,
  comments: CommentIndex,
): PostDetail {
  const scored = 'unscored' in line.verdict ? null : line.verdict;
  const { openings: _openingCount, links: _linkCount, ...row } = rowOf(line, lowerKeys(outbox), resumeHash, listing, comments);
  return {
    ...row,
    text: redactContacts(line.text),
    provider: scored === null ? null : scored.provider,
    model: scored === null ? null : scored.model,
    openings: (scored?.openings ?? []).map((opening) => ({
      role: maskedOrNull(opening.role),
      company: maskedOrNull(opening.company),
      location: maskedOrNull(opening.location),
      workMode: opening.workMode ?? null,
      limit: maskedOrNull(opening.limit),
      applyHow: opening.applyHow,
      email: addressOf(line, opening),
      link: linkOf(line, opening),
      score: Math.round(Math.max(0, Math.min(100, opening.score))),
      summary: redactContacts(opening.summary),
      met: (opening.met ?? []).map(redactContacts),
      gaps: (opening.gaps ?? []).map(redactContacts),
      fits: opening.fits,
      why: opening.why ?? null,
    })),
    links: line.links.map((link) => ({ value: link.value, text: maskedOrNull(link.text) })),
  };
}

/** The post behind each LinkedIn contact, by the contact's application id: the post's link and its author's name, masked. */
export function postOrigins(lines: readonly PostLine[]): Map<string, { url: string; author: string }> {
  const origins = new Map<string, { url: string; author: string }>();
  for (const line of newestPerPost(lines)) origins.set(`linkedin:${line.id}`, { url: line.url, author: redactContacts(line.author.name) });
  return origins;
}
