import { booleanOf, findByKey, httpsUrlOf, idOf, isRecord, numberOf, textOf } from '../../core/json-fields';
import type { NaukriStatusEntry, NaukriStatusSnapshot, PerformanceSnapshot } from '../../core/types';

// Readers for the replies of Naukri's account API (see NAUKRI_API). They take the parsed JSON and never throw: a field that
// is missing or not what it should be is left out. The field names of the applications list, of the details reply
// (totalApplicants, matchingResults, applyMatchScore) and of the search appearance timeline were seen live on 2026-10-30.
// The rest is not confirmed: where userMatching sits in a details reply, and the names of the totals, recruiter actions,
// keywords, and ratings in the performance and match score replies. Those readers look for a field by name, in any case,
// wherever it sits, and the sync logs a reply's key names (never its values) when it cannot read one.

const MAX_LABELLED = 500;
const MAX_LABEL_CHARS = 100;
const MAX_KEYWORDS = 100;

const recordOf = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined);
const listOf = (value: unknown): unknown[] | undefined => (Array.isArray(value) ? value : undefined);
const containerOf = (value: unknown): unknown[] | Record<string, unknown> | undefined =>
  Array.isArray(value) || isRecord(value) ? value : undefined;
const isDefined = <T>(value: T | undefined): value is T => value !== undefined;

// ---------------------------------------------------------------------------------------------------------------------
// The applications list

/** A date as Naukri gave it: text stays as it is, a timestamp in milliseconds becomes ISO text, and anything else is empty. */
function timestampOf(value: unknown): string {
  const text = textOf(value);
  if (text !== undefined) return text;
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/**
 * The entries of an application's `status` list. An entry with no status text is dropped; one with no id keeps the value
 * and gets id 0, so a status Naukri words in a way not seen before is still stored and shown.
 */
function statusesOf(list: unknown): NaukriStatusEntry[] {
  if (!Array.isArray(list)) return [];
  const entries: NaukriStatusEntry[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const value = textOf(item.statusValue);
    if (value === undefined) continue;
    entries.push({ id: numberOf(item.statusId) ?? 0, value, at: timestampOf(item.dateTime) });
  }
  return entries;
}

function snapshotOf(raw: unknown, syncedAt: string): NaukriStatusSnapshot | undefined {
  if (!isRecord(raw)) return undefined;
  const jobId = idOf(raw.jobId);
  if (jobId === undefined) return undefined;
  return {
    portal: 'naukri',
    jobId,
    syncedAt,
    title: textOf(raw.jobTitle) ?? 'Unknown',
    company: textOf(raw.company) ?? 'Unknown',
    location: textOf(raw.location),
    isOpen: booleanOf(raw.isOpen),
    arsScore: numberOf(raw.arsScore),
    jobActivity: textOf(raw.jobActivity),
    logoUrl: httpsUrlOf(raw.logoPath),
    statuses: statusesOf(raw.status),
  };
}

export interface HistoryPage {
  /** One snapshot for each application the reply listed with a job id, without the details `history-description` adds. */
  rows: NaukriStatusSnapshot[];
  /** How many entries the reply listed, usable or not. */
  listed: number;
  /** How many applications match the request in all, over every page, when Naukri says. */
  total?: number;
  /** How many applications a recruiter has acted on, when Naukri says. */
  recruiterActivity?: number;
}

/** Reads one page of the history reply. Undefined when it holds no applications list at all. */
export function parseHistoryPage(body: unknown, syncedAt: string): HistoryPage | undefined {
  const details = findByKey(body, /^applydetails$/i, listOf);
  if (details === undefined) return undefined;
  return {
    rows: details.map((raw) => snapshotOf(raw, syncedAt)).filter(isDefined),
    listed: details.length,
    total: findByKey(body, /^matchingrowscount$/i, numberOf),
    recruiterActivity: findByKey(body, /^recruiteractivityonapplication$/i, numberOf),
  };
}

export interface HistoryDescription {
  totalApplicants?: number;
  matchScore?: string;
  matching?: NonNullable<NaukriStatusSnapshot['matching']>;
}

/** The parts of the profile Naukri reports as matching a job, with the lower-case names to look for them under. */
const MATCHING_PARTS = [
  ['industry', 'industry'],
  ['experience', 'experience'],
  ['functionalArea', 'functionalarea'],
  ['keySkills', 'keyskills'],
  ['earlyApplicant', 'earlyapplicant'],
] as const;

/** The first boolean found under `name` (any case) in the given records, tried in order. */
function flagIn(sources: Array<Record<string, unknown>>, name: string): boolean | undefined {
  for (const source of sources) {
    const key = Object.keys(source).find((candidate) => candidate.toLowerCase() === name);
    const flag = key === undefined ? undefined : booleanOf(source[key]);
    if (flag !== undefined) return flag;
  }
  return undefined;
}

/**
 * Reads the reply of `history-description`: the applicant count, the match rating (`matchingResults.applyMatchScore`, kept
 * in upper case), and the parts of the profile that match (the `userMatching` booleans, and `earlyApplicant`).
 */
export function parseHistoryDescription(body: unknown): HistoryDescription {
  const results = findByKey(body, /^matchingresults$/i, recordOf);
  const userMatching = findByKey(results ?? body, /^usermatching$/i, recordOf);
  const sources = [userMatching, results, recordOf(body)].filter(isDefined);
  const matching: NonNullable<NaukriStatusSnapshot['matching']> = {};
  for (const [field, name] of MATCHING_PARTS) {
    const flag = flagIn(sources, name);
    if (flag !== undefined) matching[field] = flag;
  }
  return {
    totalApplicants: findByKey(body, /^totalapplicants$/i, numberOf),
    matchScore: findByKey(results ?? body, /^applymatchscore$/i, textOf)?.toUpperCase(),
    matching: Object.keys(matching).length > 0 ? matching : undefined,
  };
}

/** The status with the latest parseable date; the last of them when dates tie or none parse. Undefined for an empty list. */
export function newestStatus(statuses: NaukriStatusEntry[]): NaukriStatusEntry | undefined {
  let newest: NaukriStatusEntry | undefined;
  let newestMs = Number.NEGATIVE_INFINITY;
  for (const entry of statuses) {
    const parsed = Date.parse(entry.at);
    const ms = Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
    if (newest === undefined || ms >= newestMs) {
      newest = entry;
      newestMs = ms;
    }
  }
  return newest;
}

/** The statuses that only say the application went in. Any other status is a recruiter doing something with it. */
const NO_RECRUITER_ACTION = new Set(['applied', 'application sent']);

/** True when an application has a status beyond going in, such as viewed or shortlisted. */
export function hasRecruiterAction(statuses: NaukriStatusEntry[]): boolean {
  return statuses.some((entry) => !NO_RECRUITER_ACTION.has(entry.value.trim().toLowerCase()));
}

// ---------------------------------------------------------------------------------------------------------------------
// Profile performance

/** A label with a number, in the order a reply listed them: a day with its appearances, a keyword with its searches. */
export interface LabelledCount {
  label: string;
  count: number;
}

const LABEL_KEYS = ['keyword', 'label', 'name', 'date', 'day', 'month', 'key', 'text', 'title', 'time', 'timestamp', 'x'];
const COUNT_KEYS = ['count', 'value', 'total', 'searches', 'appearances', 'impressions', 'y'];

/** A label from text, or from a number: a timestamp in milliseconds becomes ISO text and any other number its digits. */
function labelOf(value: unknown): string | undefined {
  const text = textOf(value);
  if (text !== undefined) return text.slice(0, MAX_LABEL_CHARS);
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const date = new Date(value);
  return value >= 1e11 && !Number.isNaN(date.getTime()) ? date.toISOString() : String(value);
}

/** The first of `wanted` (matched to the record's keys in any case) whose value `read` accepts. */
function pickByName<T>(
  record: Record<string, unknown>,
  wanted: readonly string[],
  read: (value: unknown) => T | undefined,
): { key: string; value: T } | undefined {
  const keys = new Map(Object.keys(record).map((key) => [key.toLowerCase(), key]));
  for (const name of wanted) {
    const key = keys.get(name);
    if (key === undefined) continue;
    const value = read(record[key]);
    if (value !== undefined) return { key, value };
  }
  return undefined;
}

/** The first property of the record, other than `skip`, whose value `read` accepts. */
function pickFirst<T>(
  record: Record<string, unknown>,
  read: (value: unknown) => T | undefined,
  skip?: string,
): { key: string; value: T } | undefined {
  for (const [key, child] of Object.entries(record)) {
    if (key === skip) continue;
    const value = read(child);
    if (value !== undefined) return { key, value };
  }
  return undefined;
}

function labelledEntry(item: unknown): LabelledCount | undefined {
  if (typeof item === 'string') {
    const label = labelOf(item);
    // A list of bare words has no counts: each was searched at least once.
    return label === undefined ? undefined : { label, count: 1 };
  }
  if (Array.isArray(item)) {
    const label = labelOf(item[0]);
    const count = numberOf(item[1]);
    return label !== undefined && count !== undefined ? { label, count } : undefined;
  }
  if (!isRecord(item)) return undefined;
  const named = pickByName(item, LABEL_KEYS, labelOf) ?? pickFirst(item, labelOf);
  if (named === undefined) return undefined;
  const counted = pickByName(item, COUNT_KEYS, numberOf) ?? pickFirst(item, numberOf, named.key);
  return counted === undefined ? undefined : { label: named.value, count: counted.value };
}

/**
 * Labelled counts from whichever shape a reply uses: a list of { label, count } objects (the label and count may sit under
 * other names), a list of [label, count] pairs, a list of words, or an object of { label: count }. Entries that give no
 * label or no count are dropped.
 */
export function labelledCounts(value: unknown): LabelledCount[] {
  if (Array.isArray(value)) return value.slice(0, MAX_LABELLED).map(labelledEntry).filter(isDefined);
  if (!isRecord(value)) return [];
  const entries: LabelledCount[] = [];
  for (const [key, child] of Object.entries(value).slice(0, MAX_LABELLED)) {
    const count = numberOf(child) ?? (isRecord(child) ? pickByName(child, COUNT_KEYS, numberOf)?.value : undefined);
    if (count !== undefined) entries.push({ label: key.slice(0, MAX_LABEL_CHARS), count });
  }
  return entries;
}

/** A number, or an object's own `total` or `count`. */
function totalOf(value: unknown): number | undefined {
  const direct = numberOf(value);
  if (direct !== undefined) return direct;
  return isRecord(value) ? findByKey(value, /^(total|count)$/i, numberOf, 0) : undefined;
}

export interface Impressions {
  /** Times the profile came up in searches over the window. */
  total: number;
  /** Per day or per month, in the order the reply gave them. */
  timeline: LabelledCount[];
  /** What recruiters did with the profile over the window, when the reply says. */
  recruiterActions?: number;
  /** The words searched, with how often, when the reply lists them. */
  keywords: LabelledCount[];
}

const TOTAL_APPEARANCE_KEYS = [/^totalsearchappearances?$/i, /^totalappearances?$/i, /^searchappearances?(count)?$/i];

/**
 * Reads a `search-impressions` reply: the timeline under `searchAppearanceTimeline` (confirmed), the total (its own field,
 * else the sum of the timeline), the recruiter actions, and the searched keywords. Undefined when the reply holds neither a
 * timeline nor a total, which is not a reply this reader knows.
 */
export function parseImpressions(body: unknown): Impressions | undefined {
  const timeline = labelledCounts(
    findByKey(body, /^searchappearancetimeline$/i, containerOf) ?? findByKey(body, /^timeline$/i, containerOf),
  );
  let total: number | undefined;
  for (const key of TOTAL_APPEARANCE_KEYS) {
    total = findByKey(body, key, numberOf);
    if (total !== undefined) break;
  }
  total ??= findByKey(body, /^(total|count)$/i, numberOf, 0);
  if (total === undefined && timeline.length === 0) return undefined;
  return {
    total: total ?? timeline.reduce((sum, entry) => sum + entry.count, 0),
    timeline,
    recruiterActions: findByKey(body, /^(total)?recruiteractions?(count)?$/i, totalOf),
    keywords: labelledCounts(findByKey(body, /keywords?$/i, containerOf)),
  };
}

const MATCH_BUCKETS = ['complete', 'high', 'medium', 'low'] as const;

/**
 * Reads an `apply-match-score` reply: how many applications Naukri rates complete, high, medium, and low matches (numbers
 * named after the ratings, at any depth up to three), the total (its own field, else the four added up), and the counts
 * under `fields`. Undefined when the reply names none of the ratings.
 */
export function parseMatchScore(body: unknown): PerformanceSnapshot['matchScore90d'] {
  const counts = MATCH_BUCKETS.map((name) => findByKey(body, new RegExp(`^${name}(match(score)?)?$`, 'i'), numberOf, 3));
  if (counts.every((count) => count === undefined)) return undefined;
  const [complete = 0, high = 0, medium = 0, low = 0] = counts;
  const total =
    findByKey(body, /^(total|totalapplications?|totalapplies|totalapplied)$/i, numberOf, 1) ?? complete + high + medium + low;
  const fields = labelledCounts(findByKey(body, /^fields?$/i, containerOf));
  return { total, complete, high, medium, low, fields: Object.fromEntries(fields.map(({ label, count }) => [label, count])) };
}

/** Keywords by how often they were searched, most first. The same word in another case counts once, and ties keep the reply's order. */
export function rankKeywords(entries: LabelledCount[]): Array<{ keyword: string; count: number }> {
  const merged = new Map<string, { keyword: string; count: number }>();
  for (const { label, count } of entries) {
    const known = merged.get(label.toLowerCase());
    if (known) known.count += count;
    else merged.set(label.toLowerCase(), { keyword: label, count });
  }
  return [...merged.values()].sort((a, b) => b.count - a.count).slice(0, MAX_KEYWORDS);
}
