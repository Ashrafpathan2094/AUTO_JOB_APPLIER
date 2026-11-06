import { booleanOf, findByKey, httpsUrlOf, idOf, isRecord, numberOf, textOf } from '../../core/json-fields';
import type { NaukriStatusEntry, NaukriStatusSnapshot, PerformanceSnapshot } from '../../core/types';

// Readers for the replies of Naukri's account API (see NAUKRI_API). They take the parsed JSON and never throw: a field that
// is missing or not what it should be is left out. The field names of the applications list, of the details reply
// (totalApplicants, and matchingResults with applyMatchScore and an Industry, Experience, functionalArea, keySkills,
// earlyApplicant, and Location part, each an object with its own userMatching flag), of the search appearance reply
// (searchAppearanceTimeline, dayWiseSearchAppearance, totalSearchAppearances, recruiterActions, percentageChange,
// searchKeyWords), and of the match score reply (totalApplies, completeMatch, highMatch, mediumMatch, lowMatch, and
// relevantFieldMatch, each a { count, percent }) were seen live on 2026-10-30. Where a reply may differ, the readers look
// for a field by name, in any case, wherever it sits, and the sync logs a reply's key names (never its values) when it
// cannot read one.

/** The most entries read from one list or map of counts. One reply listed 593 searched keywords, so this is well above that. */
const MAX_LABELLED = 5000;
const MAX_LABEL_CHARS = 100;
const MAX_KEYWORDS = 100;

const recordOf = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined);
const listOf = (value: unknown): unknown[] | undefined => (Array.isArray(value) ? value : undefined);
const containerOf = (value: unknown): unknown[] | Record<string, unknown> | undefined =>
  Array.isArray(value) || isRecord(value) ? value : undefined;
const isDefined = <T>(value: T | undefined): value is T => value !== undefined;

// ---------------------------------------------------------------------------------------------------------------------
// Times

/** Naukri's own text for a time is Indian Standard Time, UTC+05:30. India keeps no daylight time, so the offset never changes. */
const NAUKRI_OFFSET = '+05:30';
/** A time before this is a placeholder for no date (the start of 1970 is a common stand-in), not something that happened. */
const NO_DATE_BEFORE = Date.UTC(2000, 0, 1);
// A date with an optional time and no zone, the way Naukri words a time: "2026-10-30 17:20:11".
const ZONELESS_TIME = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/;
// A zone named at the end of the text: Z, an offset, GMT, or UTC.
const NAMES_A_ZONE = /(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i;

/**
 * A time Naukri gave as text, in milliseconds since 1970, or NaN when it is no usable time (not a time, or before 2000).
 * Text that names no zone ("2026-10-30 17:20:11") is Indian Standard Time, whatever zone the machine reading it is in; text
 * that names one ("2026-10-30T11:50:11.000Z", "...+05:30") is read as written.
 */
export function naukriTimeMs(text: string): number {
  const trimmed = text.trim();
  if (trimmed === '') return Number.NaN;
  const zoneless = ZONELESS_TIME.exec(trimmed);
  let ms: number;
  if (zoneless) ms = Date.parse(`${zoneless[1]}T${zoneless[2] ?? '00:00:00'}${NAUKRI_OFFSET}`);
  else if (NAMES_A_ZONE.test(trimmed)) ms = Date.parse(trimmed);
  else ms = Date.parse(`${trimmed} GMT${NAUKRI_OFFSET.replace(':', '')}`);
  return Number.isNaN(ms) || ms < NO_DATE_BEFORE ? Number.NaN : ms;
}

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
  ['location', 'location'],
] as const;

/**
 * The flag a part of the profile carries: the part is an object holding its own `userMatching` boolean, as Naukri sends it
 * (seen live 2026-10-30), or the boolean itself.
 */
function flagOf(value: unknown): boolean | undefined {
  if (!isRecord(value)) return booleanOf(value);
  const key = Object.keys(value).find((candidate) => candidate.toLowerCase() === 'usermatching');
  return key === undefined ? undefined : booleanOf(value[key]);
}

/** The first flag found under `name` (any case) in the given records, tried in order. */
function flagIn(sources: Array<Record<string, unknown>>, name: string): boolean | undefined {
  for (const source of sources) {
    const key = Object.keys(source).find((candidate) => candidate.toLowerCase() === name);
    const flag = key === undefined ? undefined : flagOf(source[key]);
    if (flag !== undefined) return flag;
  }
  return undefined;
}

/**
 * Reads the reply of `history-description`: the applicant count, the match rating (`matchingResults.applyMatchScore`, kept
 * in upper case), and the parts of the profile that match. Each of Industry, Experience, functionalArea, keySkills,
 * earlyApplicant, and Location under `matchingResults` is an object with its own `userMatching` boolean. A bare boolean
 * under the part's name, or a `userMatching` object that holds all the parts, is read too, in case the reply takes that form.
 */
export function parseHistoryDescription(body: unknown): HistoryDescription {
  const results = findByKey(body, /^matchingresults$/i, recordOf);
  const container = findByKey(results ?? body, /^usermatching$/i, recordOf);
  const sources = [results, container, recordOf(body)].filter(isDefined);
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

/** A status's id, or 0 when it has none: Naukri's own number for the step (1 Applied, 2 Application Sent, 4 Application Viewed, 10 Resume Viewed). */
const idOfStatus = (entry: NaukriStatusEntry): number => (Number.isFinite(entry.id) ? entry.id : 0);

/**
 * The status with the latest parseable date. Naukri can date all of an application's statuses to the same second, so a tie goes
 * to the status with the higher id, which is later in the flow (a resume viewed after an application sent), whatever order
 * they are listed in; when ids tie too, or no date parses, the last listed. Undefined for an empty list.
 */
export function newestStatus(statuses: NaukriStatusEntry[]): NaukriStatusEntry | undefined {
  let newest: NaukriStatusEntry | undefined;
  let newestMs = Number.NEGATIVE_INFINITY;
  for (const entry of statuses) {
    const parsed = naukriTimeMs(entry.at);
    const ms = Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
    if (newest === undefined || ms > newestMs || (ms === newestMs && idOfStatus(entry) >= idOfStatus(newest))) {
      newest = entry;
      newestMs = ms;
    }
  }
  return newest;
}

/** The statuses that only say the application went in. Any other status is a recruiter doing something with it. */
const NO_RECRUITER_ACTION = new Set(['applied', 'application sent', 'application submitted', 'submitted']);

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

/** A number, or an object's own `total`, `count`, or `value`. */
function totalOf(value: unknown): number | undefined {
  const direct = numberOf(value);
  if (direct !== undefined) return direct;
  return isRecord(value) ? findByKey(value, /^(total|count|value)$/i, numberOf, 0) : undefined;
}

/** True for a label of digits only, such as "2" or "2024". */
const isNumericLabel = (label: string): boolean => /^\d+(?:[.,]\d+)*$/.test(label.trim());

export interface Impressions {
  /** The window's own total (`dayWiseSearchAppearance`), which equals the sum of its timeline. */
  windowTotal?: number;
  /**
   * `totalSearchAppearances`, the 90-day total whatever `days` the call asked for. Naukri fills it only when the call passes
   * totalAppearances=1; without that it comes back 0.
   */
  total90d?: number;
  /** Per day or per month, in the order the reply gave them. */
  timeline: LabelledCount[];
  /** What recruiters did with the profile over 90 days (`recruiterActions`): like `total90d`, filled only with totalAppearances=1. */
  recruiterActions?: number;
  /**
   * `percentageChange`: one figure whatever `days` says (172 for 7, 30 and 90 days alike on 2026-10-31, with or without
   * totalAppearances), kept as changePercent for the record and never shown as a comparison of periods.
   */
  changePercent?: number;
  /** The words searched, with how often, when the reply lists them. Entries whose word is only digits are left out. */
  keywords: LabelledCount[];
}

/** The numbers of a timeline added up. */
export const sumOf = (timeline: LabelledCount[]): number => timeline.reduce((sum, entry) => sum + entry.count, 0);

/** The figure when it is more than zero. A zero is also how Naukri answers a figure it was not asked to fill in. */
export const positive = (figure: number | undefined): number | undefined => (figure !== undefined && figure > 0 ? figure : undefined);

/**
 * Reads a `search-impressions` reply (the fields were seen live on 2026-10-30): the timeline under
 * `searchAppearanceTimeline`, the window's own total (`dayWiseSearchAppearance`), the 90-day total and the recruiter actions
 * (`totalSearchAppearances`, `recruiterActions`), `percentageChange` (one figure whatever `days` says, kept as changePercent
 * for the record and never shown as a comparison of periods), and the searched keywords (`searchKeyWords`, where Naukri also
 * lists purely numeric keys, which are dropped). Undefined when the reply holds no timeline and no total, which is not a
 * reply this reader knows.
 */
export function parseImpressions(body: unknown): Impressions | undefined {
  const timeline = labelledCounts(
    findByKey(body, /^searchappearancetimeline$/i, containerOf) ?? findByKey(body, /^timeline$/i, containerOf),
  );
  const windowTotal = findByKey(body, /^daywisesearchappearances?$/i, totalOf);
  const total90d = findByKey(body, /^totalsearchappearances?$/i, totalOf);
  if (windowTotal === undefined && total90d === undefined && timeline.length === 0) return undefined;
  return {
    windowTotal,
    total90d,
    timeline,
    recruiterActions: findByKey(body, /^(total)?recruiteractions?(count)?$/i, totalOf),
    changePercent: findByKey(body, /^percentagechange$/i, percentOf),
    keywords: labelledCounts(findByKey(body, /keywords?$/i, containerOf)).filter((entry) => !isNumericLabel(entry.label)),
  };
}

const MATCH_BUCKETS = ['complete', 'high', 'medium', 'low'] as const;

/** One rating or one part of the profile in a match score reply: how many applications, and what percentage of them. */
interface Share {
  count?: number;
  percent?: number;
}

/** A percentage from a number, or from text such as "45" or "45%". */
function percentOf(value: unknown): number | undefined {
  const text = textOf(value);
  return numberOf(text?.endsWith('%') ? text.slice(0, -1) : value);
}

/** A { count, percent } pair as Naukri sends it. A bare number is read as a count. Undefined when it holds neither. */
function shareOf(value: unknown): Share | undefined {
  if (!isRecord(value)) {
    const count = numberOf(value);
    return count === undefined ? undefined : { count };
  }
  const count = pickByName(value, ['count', 'total', 'value'], numberOf)?.value;
  const percent = pickByName(value, ['percent', 'percentage', 'pct'], percentOf)?.value;
  return count === undefined && percent === undefined ? undefined : { count, percent };
}

/**
 * Reads an `apply-match-score` reply: `totalApplies`, and for each rating (`completeMatch`, `highMatch`, `mediumMatch`,
 * `lowMatch`) and each part of the profile under `relevantFieldMatch` (Industry, Experience, functionalArea, keySkills,
 * earlyApplicant, Location) a { count, percent } pair. The percentages are kept as Naukri gives them, with the counts
 * beside them; a pair that lacks its percentage gets one worked out from its count and the total. The total is
 * `totalApplies`, else the ratings' counts added up. Undefined when the reply names none of the ratings.
 */
export function parseMatchScore(body: unknown): PerformanceSnapshot['matchScore90d'] {
  const shares = MATCH_BUCKETS.map((name) => findByKey(body, new RegExp(`^${name}(match(score)?)?$`, 'i'), shareOf, 3));
  if (shares.every((share) => share === undefined)) return undefined;
  const bucketCounts = shares.map((share) => share?.count);
  const total =
    findByKey(body, /^(total|totalapplications?|totalapplies|totalapplied)$/i, numberOf, 1) ??
    bucketCounts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  const percentFor = (share: Share | undefined): number =>
    share?.percent ?? (share?.count !== undefined && total > 0 ? Math.round((share.count * 100) / total) : 0);
  const [complete, high, medium, low] = shares.map(percentFor);

  const parts = findByKey(body, /^(relevantfieldmatch|fields?)$/i, recordOf);
  const fields: Record<string, number> = {};
  const fieldCounts: Record<string, number> = {};
  if (parts !== undefined) {
    for (const [field, name] of MATCHING_PARTS) {
      const share = pickByName(parts, [name], shareOf)?.value;
      if (share === undefined) continue;
      fields[field] = percentFor(share);
      if (share.count !== undefined) fieldCounts[field] = share.count;
    }
  }

  const [completeCount, highCount, mediumCount, lowCount] = bucketCounts;
  const allCounted = bucketCounts.every((count) => count !== undefined);
  return {
    total,
    complete,
    high,
    medium,
    low,
    fields,
    ...(allCounted
      ? { counts: { complete: completeCount ?? 0, high: highCount ?? 0, medium: mediumCount ?? 0, low: lowCount ?? 0 } }
      : {}),
    ...(Object.keys(fieldCounts).length > 0 ? { fieldCounts } : {}),
  };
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
