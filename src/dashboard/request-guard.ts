import type { IncomingHttpHeaders } from 'node:http';
import type { AnswerSource, PortalId } from '../core/types';
import { isSiteId } from '../portals/sites';
import {
  isCalendarDay,
  isStage,
  ROW_KINDS,
  SKIPPED_SORT_KEYS,
  SORT_KEYS,
  TRACKED_KINDS,
  type RowFilter,
  type RowKind,
  type SkippedQuery,
  type SkippedSortKey,
  type SortKey,
  type Stage,
} from './aggregate';
import { USAGE_PURPOSES, type UsagePurpose } from '../storage/ai-usage-store';
import type { AuditQuery } from './audit';
import type { ContactsQuery } from './contacts';
import { POST_SORT_KEYS, POST_VIEWS, type PostsQuery } from './posts';

export type Parsed<T> = { value: T } | { error: string };

export interface ApplicationsQuery {
  /** The filter, without `companies` and `statuses`: those need the data's own names to read (see `resolveNames`). */
  filter: RowFilter;
  /** The companies and Naukri statuses asked for, as given. */
  companyValues: string[];
  statusValues: string[];
  sort: SortKey;
  dir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;
const MAX_QUERY_LENGTH = 200;
const MAX_LIST_VALUES = 100;
const MAX_PAGE = 1_000_000;

const ANSWER_SOURCES: readonly AnswerSource[] = ['ai', 'note', 'rule', 'cache', 'human', 'guess'];

/** A value cut to the longest one a filter takes, by characters rather than code units. */
const capped = (value: string): string => Array.from(value.trim()).slice(0, MAX_QUERY_LENGTH).join('');

/**
 * The values of a list filter: every occurrence of the parameter, each split at commas (`kind=application,unknown`). Empty
 * values count as absent. Undefined when the filter was not given at all.
 */
function listOf(params: URLSearchParams, name: string): string[] | undefined {
  const values = params
    .getAll(name)
    .flatMap((value) => value.split(','))
    .map(capped)
    .filter((value) => value !== '');
  return values.length > 0 ? [...new Set(values)].slice(0, MAX_LIST_VALUES) : undefined;
}

/** Every occurrence of the parameter as it was given, not split: for names that may hold a comma (see `resolveNames`). */
function valuesOf(params: URLSearchParams, name: string): string[] {
  const values = params
    .getAll(name)
    .map(capped)
    .filter((value) => value !== '');
  return [...new Set(values)].slice(0, MAX_LIST_VALUES);
}

/**
 * The names a request asks for, in lower case. A value is one name when it is a name the data has (a company called
 * "Acme, Inc."); otherwise it is several names split at its commas (`company=Acme,Beta`). Undefined when none were asked for.
 */
export function resolveNames(values: readonly string[], known: ReadonlySet<string>): Set<string> | undefined {
  if (values.length === 0) return undefined;
  const names = new Set<string>();
  for (const value of values) {
    const whole = value.trim().toLowerCase();
    if (known.has(whole) || !whole.includes(',')) names.add(whole);
    else for (const part of whole.split(',')) if (part.trim() !== '') names.add(part.trim());
  }
  return names;
}

function oneOf<T extends string>(values: readonly string[], allowed: readonly T[]): T[] | undefined {
  const known = values.filter((value): value is T => (allowed as readonly string[]).includes(value));
  return known.length === values.length ? known : undefined;
}

function flagOf(params: URLSearchParams, name: string): Parsed<boolean | undefined> {
  const raw = (params.get(name) ?? '').trim().toLowerCase();
  if (raw === '') return { value: undefined };
  if (['1', 'true', 'yes'].includes(raw)) return { value: true };
  if (['0', 'false', 'no'].includes(raw)) return { value: false };
  return { error: `invalid ${name}` };
}

function dayOf(params: URLSearchParams, name: string): Parsed<string | undefined> {
  const raw = (params.get(name) ?? '').trim();
  if (raw === '') return { value: undefined };
  return isCalendarDay(raw) ? { value: raw } : { error: `invalid ${name}` };
}

/** The `site` a request asks for: a site in the list, or none when the parameter is absent. Any other value is an error. */
function siteOf(params: URLSearchParams): Parsed<PortalId | undefined> {
  const raw = (params.get('site') ?? '').trim();
  if (raw === '') return { value: undefined };
  return isSiteId(raw) ? { value: raw } : { error: 'invalid site' };
}

/** Reads the `site` of a route that takes nothing else (`/api/companies`, `/api/runs`): the sites to keep, or every site. */
export function parseSiteQuery(params: URLSearchParams): Parsed<{ portals?: ReadonlySet<PortalId> }> {
  const site = siteOf(params);
  if ('error' in site) return site;
  return { value: { portals: site.value === undefined ? undefined : new Set([site.value]) } };
}

/** A bound of the AI score filter: a whole number from 0 to 100, or none when the parameter is absent. */
function scoreOf(params: URLSearchParams, name: string): Parsed<number | undefined> {
  const raw = (params.get(name) ?? '').trim();
  if (raw === '') return { value: undefined };
  if (!/^\d{1,3}$/.test(raw) || Number(raw) > 100) return { error: `invalid ${name}` };
  return { value: Number(raw) };
}

/** A bound of Naukri's own match score: a number from 0 to 100, decimals allowed, or none when the parameter is absent. */
function matchScoreOf(params: URLSearchParams, name: string): Parsed<number | undefined> {
  const raw = (params.get(name) ?? '').trim();
  if (raw === '') return { value: undefined };
  if (!/^\d{1,3}(\.\d+)?$/.test(raw) || Number(raw) > 100) return { error: `invalid ${name}` };
  return { value: Number(raw) };
}

/** The least and the most AI score a request asks for (`<prefix>Min`, `<prefix>Max`), the least no more than the most. */
function scoreRangeOf(params: URLSearchParams, prefix: string): Parsed<{ min?: number; max?: number }> {
  const min = scoreOf(params, `${prefix}Min`);
  if ('error' in min) return min;
  const max = scoreOf(params, `${prefix}Max`);
  if ('error' in max) return max;
  if (min.value !== undefined && max.value !== undefined && min.value > max.value) return { error: `${prefix}Min is above ${prefix}Max` };
  return { value: { min: min.value, max: max.value } };
}

function integerOf(params: URLSearchParams, name: string, fallback: number, min: number, max: number): Parsed<number> {
  const raw = (params.get(name) ?? '').trim();
  if (raw === '') return { value: fallback };
  if (!/^\d{1,9}$/.test(raw)) return { error: `invalid ${name}` };
  const value = Number(raw);
  return value < min ? { error: `invalid ${name}` } : { value: Math.min(value, max) };
}

/**
 * Reads the query of `/api/applications` and `/api/export.csv`. With no `kind` the rows are the real applications (made by
 * the tool, outcome unknown, or only on the site). A value that is not one of the known ones is an error, not a filter that
 * matches nothing; a `pageSize` above the most allowed is cut to it. `site` keeps one site's rows.
 */
export function parseApplicationsQuery(params: URLSearchParams): Parsed<ApplicationsQuery> {
  // Links from before the kind was renamed still say naukri_only.
  const kinds = listOf(params, 'kind')?.map((kind) => (kind === 'naukri_only' ? 'site_only' : kind));
  const knownKinds = kinds === undefined ? undefined : oneOf<RowKind>(kinds, ROW_KINDS);
  if (kinds !== undefined && knownKinds === undefined) return { error: 'invalid kind' };
  const site = siteOf(params);
  if ('error' in site) return site;

  const stages = listOf(params, 'stage');
  if (stages !== undefined && !stages.every(isStage)) return { error: 'invalid stage' };

  const sources = listOf(params, 'source');
  const knownSources = sources === undefined ? undefined : oneOf<AnswerSource>(sources, ANSWER_SOURCES);
  if (sources !== undefined && knownSources === undefined) return { error: 'invalid source' };

  const from = dayOf(params, 'from');
  if ('error' in from) return from;
  const to = dayOf(params, 'to');
  if ('error' in to) return to;
  if (from.value !== undefined && to.value !== undefined && from.value > to.value) return { error: 'from is after to' };

  const questions = flagOf(params, 'questions');
  if ('error' in questions) return questions;
  const starred = flagOf(params, 'starred');
  if ('error' in starred) return starred;

  const followUp = (params.get('followUp') ?? '').trim();
  if (followUp !== '' && followUp !== 'due') return { error: 'invalid followUp' };

  // Naukri's own match: at least `matchMin`, and under `matchBelow`.
  const matchMin = matchScoreOf(params, 'matchMin');
  if ('error' in matchMin) return matchMin;
  const matchBelow = matchScoreOf(params, 'matchBelow');
  if ('error' in matchBelow) return matchBelow;

  // The AI's score, apart from Naukri's own match above: `aiMin` and `aiMax`, and `ai` (scored or unscored).
  const ai = scoreRangeOf(params, 'ai');
  if ('error' in ai) return ai;
  const aiRaw = (params.get('ai') ?? '').trim();
  if (aiRaw !== '' && aiRaw !== 'scored' && aiRaw !== 'unscored') return { error: 'invalid ai' };

  const sortRaw = (params.get('sort') ?? '').trim() || 'appliedAt';
  if (!(SORT_KEYS as readonly string[]).includes(sortRaw)) return { error: 'invalid sort' };
  const dirRaw = (params.get('dir') ?? '').trim() || 'desc';
  if (dirRaw !== 'asc' && dirRaw !== 'desc') return { error: 'invalid dir' };

  const page = integerOf(params, 'page', 1, 1, MAX_PAGE);
  if ('error' in page) return page;
  const pageSize = integerOf(params, 'pageSize', DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  if ('error' in pageSize) return pageSize;

  const search = capped(params.get('search') ?? '').toLowerCase();
  const runs = listOf(params, 'run');

  return {
    value: {
      filter: {
        portals: site.value === undefined ? undefined : new Set([site.value]),
        search: search === '' ? undefined : search,
        kinds: new Set<RowKind>(knownKinds ?? TRACKED_KINDS),
        stages: stages === undefined ? undefined : new Set(stages as Stage[]),
        from: from.value,
        to: to.value,
        runs: runs === undefined ? undefined : new Set(runs),
        sources: knownSources === undefined ? undefined : new Set(knownSources),
        matchMin: matchMin.value,
        matchBelow: matchBelow.value,
        questions: questions.value,
        starred: starred.value,
        followUpDue: followUp === 'due' ? true : undefined,
        aiMin: ai.value.min,
        aiMax: ai.value.max,
        aiScored: aiRaw === '' ? undefined : aiRaw === 'scored',
      },
      companyValues: valuesOf(params, 'company'),
      statusValues: valuesOf(params, 'status'),
      sort: sortRaw as SortKey,
      dir: dirRaw,
      page: page.value,
      pageSize: pageSize.value,
    },
  };
}

/** Reads the `from` and `to` days of `/api/overview`. */
/** A reason key as the runner writes it: lower-case letters and underscores. */
const SKIP_REASON_KEY = /^[a-z_]{1,40}$/;

export interface ContactsRequest extends ContactsQuery {
  page: number;
  pageSize: number;
  /** `csv` answers the whole list as a file; `json`, one page. */
  format: 'json' | 'csv';
}

/**
 * Reads the query of `/api/contacts`: `kind` (link, email, or phone, required), `site`, `from` and `to` (days), `search`, `state`
 * (active, the default, removed, or all; the email rows only), `page`, `pageSize`, and `format` (csv for the export). A value
 * that is not one of the known ones is an error.
 */
export function parseContactsQuery(params: URLSearchParams): Parsed<ContactsRequest> {
  const kind = (params.get('kind') ?? '').trim();
  if (kind !== 'link' && kind !== 'email' && kind !== 'phone') return { error: 'invalid kind' };
  const state = (params.get('state') ?? '').trim() || 'active';
  if (state !== 'active' && state !== 'removed' && state !== 'all') return { error: 'invalid state' };
  const site = siteOf(params);
  if ('error' in site) return site;
  const from = dayOf(params, 'from');
  if ('error' in from) return from;
  const to = dayOf(params, 'to');
  if ('error' in to) return to;
  if (from.value !== undefined && to.value !== undefined && from.value > to.value) return { error: 'from is after to' };
  const page = integerOf(params, 'page', 1, 1, MAX_PAGE);
  if ('error' in page) return page;
  const pageSize = integerOf(params, 'pageSize', DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  if ('error' in pageSize) return pageSize;
  const formatRaw = (params.get('format') ?? '').trim() || 'json';
  if (formatRaw !== 'json' && formatRaw !== 'csv') return { error: 'invalid format' };
  const search = capped(params.get('search') ?? '').toLowerCase();
  return {
    value: {
      kind,
      ...(site.value === undefined ? {} : { portals: new Set([site.value]) }),
      ...(from.value === undefined ? {} : { from: from.value }),
      ...(to.value === undefined ? {} : { to: to.value }),
      ...(search === '' ? {} : { search }),
      state,
      page: page.value,
      pageSize: pageSize.value,
      format: formatRaw,
    },
  };
}

export interface PostsRequest extends PostsQuery {
  /** `csv` answers the whole list as a file; `json`, one page. */
  format: 'json' | 'csv';
}

/**
 * Reads the query of `/api/posts`: `view` (jobs, the default, all, fit, address, emailed, or not_job), `search`, `from` and `to`
 * (days the post was read), `scoreMin` and `scoreMax`, `scored`, `sort` (readAt, the default, or score), `dir`, `page`,
 * `pageSize`, and `format` (csv for the export). A value that is not one of the known ones is an error.
 */
export function parsePostsQuery(params: URLSearchParams): Parsed<PostsRequest> {
  const view = (params.get('view') ?? '').trim() || 'jobs';
  if (!(POST_VIEWS as readonly string[]).includes(view)) return { error: 'invalid view' };
  const from = dayOf(params, 'from');
  if ('error' in from) return from;
  const to = dayOf(params, 'to');
  if ('error' in to) return to;
  if (from.value !== undefined && to.value !== undefined && from.value > to.value) return { error: 'from is after to' };
  const score = scoreRangeOf(params, 'score');
  if ('error' in score) return score;
  const scored = flagOf(params, 'scored');
  if ('error' in scored) return scored;
  const sort = (params.get('sort') ?? '').trim() || 'readAt';
  if (!(POST_SORT_KEYS as readonly string[]).includes(sort)) return { error: 'invalid sort' };
  const dir = (params.get('dir') ?? '').trim() || 'desc';
  if (dir !== 'asc' && dir !== 'desc') return { error: 'invalid dir' };
  const page = integerOf(params, 'page', 1, 1, MAX_PAGE);
  if ('error' in page) return page;
  const pageSize = integerOf(params, 'pageSize', DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  if ('error' in pageSize) return pageSize;
  const format = (params.get('format') ?? '').trim() || 'json';
  if (format !== 'json' && format !== 'csv') return { error: 'invalid format' };
  const search = capped(params.get('search') ?? '').toLowerCase();
  return {
    value: {
      view: view as PostsQuery['view'],
      ...(search === '' ? {} : { search }),
      ...(score.value.min === undefined ? {} : { scoreMin: score.value.min }),
      ...(score.value.max === undefined ? {} : { scoreMax: score.value.max }),
      ...(scored.value === undefined ? {} : { scored: scored.value }),
      ...(from.value === undefined ? {} : { from: from.value }),
      ...(to.value === undefined ? {} : { to: to.value }),
      sort: sort as PostsQuery['sort'],
      dir,
      page: page.value,
      pageSize: pageSize.value,
      format,
    },
  };
}

export interface AuditRequest extends AuditQuery {
  /** `csv` answers every call the filters keep as a file; `json`, one page. */
  format: 'json' | 'csv';
}

/**
 * Reads the query of `/api/audit`: `from` and `to` (days the call was made), `provider`, `command`, `purpose` (one of the
 * purposes a call names), `outcome` (ok or failed), `page`, `pageSize`, and `format` (csv for the export). A value that is not
 * one of the known ones is an error.
 */
export function parseAuditQuery(params: URLSearchParams): Parsed<AuditRequest> {
  const from = dayOf(params, 'from');
  if ('error' in from) return from;
  const to = dayOf(params, 'to');
  if ('error' in to) return to;
  if (from.value !== undefined && to.value !== undefined && from.value > to.value) return { error: 'from is after to' };
  const purpose = (params.get('purpose') ?? '').trim();
  if (purpose !== '' && !(USAGE_PURPOSES as readonly string[]).includes(purpose)) return { error: 'invalid purpose' };
  const outcome = (params.get('outcome') ?? '').trim();
  if (outcome !== '' && outcome !== 'ok' && outcome !== 'failed') return { error: 'invalid outcome' };
  const page = integerOf(params, 'page', 1, 1, MAX_PAGE);
  if ('error' in page) return page;
  const pageSize = integerOf(params, 'pageSize', DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  if ('error' in pageSize) return pageSize;
  const format = (params.get('format') ?? '').trim() || 'json';
  if (format !== 'json' && format !== 'csv') return { error: 'invalid format' };
  const provider = capped(params.get('provider') ?? '');
  const command = capped(params.get('command') ?? '');
  return {
    value: {
      ...(from.value === undefined ? {} : { from: from.value }),
      ...(to.value === undefined ? {} : { to: to.value }),
      ...(provider === '' ? {} : { provider }),
      ...(purpose === '' ? {} : { purpose: purpose as UsagePurpose }),
      ...(command === '' ? {} : { command }),
      ...(outcome === '' ? {} : { outcome }),
      page: page.value,
      pageSize: pageSize.value,
      format,
    },
  };
}

export function parseSkippedQuery(params: URLSearchParams): Parsed<SkippedQuery> {
  const site = siteOf(params);
  if ('error' in site) return site;
  const stateRaw = (params.get('state') ?? '').trim() || 'pending';
  if (stateRaw !== 'pending' && stateRaw !== 'applied' && stateRaw !== 'discarded') return { error: 'invalid state' };
  const reasons = listOf(params, 'reason');
  if (reasons !== undefined && !reasons.every((reason) => SKIP_REASON_KEY.test(reason))) return { error: 'invalid reason' };
  const from = dayOf(params, 'from');
  if ('error' in from) return from;
  const to = dayOf(params, 'to');
  if ('error' in to) return to;
  if (from.value !== undefined && to.value !== undefined && from.value > to.value) return { error: 'from is after to' };
  const score = scoreRangeOf(params, 'score');
  if ('error' in score) return score;
  const scored = flagOf(params, 'scored');
  if ('error' in scored) return scored;
  const sortRaw = (params.get('sort') ?? '').trim() || 'skippedAt';
  if (!(SKIPPED_SORT_KEYS as readonly string[]).includes(sortRaw)) return { error: 'invalid sort' };
  const dirRaw = (params.get('dir') ?? '').trim() || 'desc';
  if (dirRaw !== 'asc' && dirRaw !== 'desc') return { error: 'invalid dir' };
  const page = integerOf(params, 'page', 1, 1, MAX_PAGE);
  if ('error' in page) return page;
  const pageSize = integerOf(params, 'pageSize', DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  if ('error' in pageSize) return pageSize;
  const search = capped(params.get('search') ?? '').toLowerCase();
  return {
    value: {
      portals: site.value === undefined ? undefined : new Set([site.value]),
      state: stateRaw,
      reasons: reasons === undefined ? undefined : new Set(reasons),
      search: search === '' ? undefined : search,
      from: from.value,
      to: to.value,
      scoreMin: score.value.min,
      scoreMax: score.value.max,
      scored: scored.value,
      sort: sortRaw as SkippedSortKey,
      dir: dirRaw,
      page: page.value,
      pageSize: pageSize.value,
    },
  };
}

export function parseOverviewQuery(params: URLSearchParams): Parsed<{ from?: string; to?: string; since?: string; portals?: ReadonlySet<PortalId> }> {
  const from = dayOf(params, 'from');
  if ('error' in from) return from;
  const to = dayOf(params, 'to');
  if ('error' in to) return to;
  const site = siteOf(params);
  if ('error' in site) return site;
  const since = params.get('since');
  if (since !== null && Number.isNaN(Date.parse(since))) return { error: 'invalid since' };
  return { value: { from: from.value, to: to.value, since: since ?? undefined, portals: site.value === undefined ? undefined : new Set([site.value]) } };
}

const LOOPBACK_NAMES = ['127.0.0.1', 'localhost', '[::1]'];

// The Host values a browser sends for this server. Browsers leave out the port when it is the default, 80.
function allowedHosts(localPort: number): string[] {
  return LOOPBACK_NAMES.flatMap((name) => (localPort === 80 ? [name, `${name}:80`] : [`${name}:${localPort}`]));
}

// DNS rebinding: a page from another site can point its own name at 127.0.0.1 and read this server through the
// browser, but the Host header still names that site. So a request is served only when its Host names this server's
// loopback address. A browser that also sends Origin must send a loopback http origin.
export function isAllowedRequest(headers: IncomingHttpHeaders, localPort: number | undefined): boolean {
  if (localPort === undefined) return false;
  const hosts = allowedHosts(localPort);
  const host = headers.host?.toLowerCase();
  if (host === undefined || !hosts.includes(host)) return false;
  const origin = headers.origin;
  if (origin === undefined) return true;
  return hosts.some((allowed) => `http://${allowed}` === origin.toLowerCase());
}
