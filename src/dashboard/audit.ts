import { redactContacts } from '../core/contacts';
import { USAGE_PURPOSES, type AiUsageLine, type UsagePurpose } from '../storage/ai-usage-store';
import type { CsvCell } from './csv';
import type { DayKey } from './stats';

/** The Audit page's words for each purpose of a call. */
export const PURPOSE_LABELS: Record<UsagePurpose, string> = {
  answer: 'Screening answer',
  guess: 'Best guess',
  note: 'Wellfound note',
  email: 'Email',
  whatsapp: 'WhatsApp message',
  match: 'Job match',
  company_site_match: 'Company-site match',
  post: 'LinkedIn post',
  test: 'test-ai',
  other: 'Other',
};

export interface AuditQuery {
  /** The days (the dashboard's own) the calls were made on or after, and on or before. */
  from?: string;
  to?: string;
  provider?: string;
  purpose?: UsagePurpose;
  command?: string;
  outcome?: 'ok' | 'failed';
  page: number;
  pageSize: number;
}

/** What a set of calls added up to. */
export interface TokenSums {
  calls: number;
  failed: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  /** Calls whose provider reported no token count at all: they add nothing to the token sums. */
  withoutCounts: number;
  ms: number;
}

/** One call as the page lists it; every text is masked as the dashboard masks any text it sends. */
export interface AuditRow {
  at: string;
  command: string;
  runId: string | null;
  purpose: UsagePurpose;
  /** True for a second ask, made after the first reply was refused. */
  correction: boolean;
  about: string | null;
  provider: string;
  model: string;
  ok: boolean;
  kind: string | null;
  status: number | null;
  ms: number;
  promptTokens: number | null;
  cachedTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  /** The call's total tokens: the provider's own figure, else prompt plus completion, else the prompt's alone; null with none. */
  totalTokens: number | null;
}

export interface AuditView {
  /** The calls whose time is not a date: they are in no day, range, today, or week, and are counted here. */
  undated: number;
  /** The days the figures cover; null for no bound. */
  range: { from: string | null; to: string | null };
  totals: TokenSums;
  today: TokenSums;
  allTime: TokenSums & { firstAt: string | null };
  byDay: Array<{ day: string; calls: number; failed: number; totalTokens: number; byProvider: Record<string, number> }>;
  /** The providers with a call in the range, by name. */
  providers: string[];
  byProvider: Array<{ provider: string; model: string } & TokenSums>;
  byPurpose: Array<{ purpose: UsagePurpose; label: string } & TokenSums>;
  byCommand: Array<{ command: string; runId: string | null; firstAt: string; lastAt: string } & TokenSums>;
  rows: AuditRow[];
  /** The calls the filters keep. */
  total: number;
  page: number;
  pageSize: number;
  /** The calls of the range that the provider, purpose, and command filters keep, by outcome. */
  counts: { all: number; ok: number; failed: number };
  /** What the filters can be set to, from every call. */
  filters: { providers: string[]; purposes: string[]; commands: string[] };
}

const emptySums = (): TokenSums => ({ calls: 0, failed: 0, promptTokens: 0, cachedTokens: 0, completionTokens: 0, reasoningTokens: 0, totalTokens: 0, withoutCounts: 0, ms: 0 });

/** A line's total tokens: its own total when given, else prompt plus completion when both are, else the prompt's alone. */
function totalOf(line: AiUsageLine): number | null {
  if (line.totalTokens !== undefined) return line.totalTokens;
  if (line.promptTokens !== undefined && line.completionTokens !== undefined) return line.promptTokens + line.completionTokens;
  return line.promptTokens ?? null;
}

const hasCounts = (line: AiUsageLine): boolean =>
  [line.promptTokens, line.cachedTokens, line.completionTokens, line.reasoningTokens, line.totalTokens].some((count) => count !== undefined);

function add(sums: TokenSums, line: AiUsageLine): void {
  sums.calls += 1;
  if (!line.ok) sums.failed += 1;
  sums.promptTokens += line.promptTokens ?? 0;
  sums.cachedTokens += line.cachedTokens ?? 0;
  sums.completionTokens += line.completionTokens ?? 0;
  sums.reasoningTokens += line.reasoningTokens ?? 0;
  sums.totalTokens += totalOf(line) ?? 0;
  if (!hasCounts(line)) sums.withoutCounts += 1;
  sums.ms += line.ms;
}

function sumOf(lines: readonly AiUsageLine[]): TokenSums {
  const sums = emptySums();
  for (const line of lines) add(sums, line);
  return sums;
}

/** Groups the lines by a key, summing each group; the groups come in the order their first line appears. */
function grouped<K>(lines: readonly AiUsageLine[], keyOf: (line: AiUsageLine) => string, head: (line: AiUsageLine) => K): Array<{ head: K; sums: TokenSums; lines: AiUsageLine[] }> {
  const groups = new Map<string, { head: K; sums: TokenSums; lines: AiUsageLine[] }>();
  for (const line of lines) {
    const key = keyOf(line);
    let group = groups.get(key);
    if (group === undefined) {
      group = { head: head(line), sums: emptySums(), lines: [] };
      groups.set(key, group);
    }
    add(group.sums, line);
    group.lines.push(line);
  }
  return [...groups.values()];
}

const timeOf = (iso: string): number => {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? 0 : time;
};

/**
 * The line with the free texts the log holds masked, so nothing that came from the file reaches a page unmasked. `about` and
 * `runId` are left as written: `about` is already a masked reference (`post c1a2b3c4d5e6f7a8`), and a run id is a date and a time
 * (`20261205-101530`), which masking would take for a phone number.
 */
const masked = (line: AiUsageLine): AiUsageLine => ({
  ...line,
  command: redactContacts(line.command),
  provider: redactContacts(line.provider),
  model: redactContacts(line.model),
  ...(line.kind === undefined ? {} : { kind: redactContacts(line.kind) as AiUsageLine['kind'] }),
});

function rowOf(line: AiUsageLine): AuditRow {
  return {
    at: line.at,
    command: line.command,
    runId: line.runId ?? null,
    purpose: line.purpose,
    correction: line.correction === true,
    about: line.about ?? null,
    provider: line.provider,
    model: line.model,
    ok: line.ok,
    kind: line.kind ?? null,
    status: line.status ?? null,
    ms: line.ms,
    promptTokens: line.promptTokens ?? null,
    cachedTokens: line.cachedTokens ?? null,
    completionTokens: line.completionTokens ?? null,
    reasoningTokens: line.reasoningTokens ?? null,
    totalTokens: totalOf(line),
  };
}

const MS_PER_DAY = 86_400_000;
/** A gap between two days is filled in for the chart only up to this many days, so a log with a stray old line stays small. */
const MAX_FILLED_DAYS = 366;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** True for a line whose `at` reads as a date; a line with any other text is left out of every day and period. */
const isDated = (line: AiUsageLine): boolean => !Number.isNaN(Date.parse(line.at));

/** The day after a calendar day ("YYYY-MM-DD"), by the calendar and not by the zone; null when the day is not a date. */
function nextDay(day: string): string | null {
  const [year, month, date] = day.split('-').map(Number);
  const time = Date.UTC(year, month - 1, date) + MS_PER_DAY;
  return Number.isNaN(new Date(time).getTime()) ? null : new Date(time).toISOString().slice(0, 10);
}

function byDayOf(lines: readonly AiUsageLine[], dayKey: DayKey): AuditView['byDay'] {
  const days = new Map<string, AuditView['byDay'][number]>();
  for (const line of lines) {
    const day = dayKey(line.at);
    let entry = days.get(day);
    if (entry === undefined) {
      entry = { day, calls: 0, failed: 0, totalTokens: 0, byProvider: {} };
      days.set(day, entry);
    }
    const tokens = totalOf(line) ?? 0;
    entry.calls += 1;
    if (!line.ok) entry.failed += 1;
    entry.totalTokens += tokens;
    entry.byProvider[line.provider] = (entry.byProvider[line.provider] ?? 0) + tokens;
  }
  const present = [...days.keys()].sort();
  const dated = present.filter((day) => DAY_KEY.test(day));
  const first = dated[0];
  const last = dated[dated.length - 1];
  if (first === undefined || last === undefined) return present.map((day) => days.get(day) as AuditView['byDay'][number]);
  const result: AuditView['byDay'] = [];
  let day: string | null = first;
  for (let steps = 0; day !== null && day <= last && steps <= MAX_FILLED_DAYS; day = nextDay(day), steps += 1) {
    result.push(days.get(day) ?? { day, calls: 0, failed: 0, totalTokens: 0, byProvider: {} });
  }
  // A range wider than the limit, or a day that cannot be stepped past, shows the days that have calls only.
  const complete = day !== null && day > last;
  const other = present.filter((key) => !DAY_KEY.test(key));
  if (!complete) return present.map((key) => days.get(key) as AuditView['byDay'][number]);
  return [...result, ...other.map((key) => days.get(key) as AuditView['byDay'][number])];
}

const byTokens = <T extends TokenSums>(a: T, b: T): number => b.totalTokens - a.totalTokens || b.calls - a.calls;

/**
 * The Audit page: the calls of the date range summed (totals, by day with a split by provider, by provider and model, by purpose,
 * by command and run), and the calls themselves, newest first, kept by the provider, purpose, command, and outcome filters and
 * paged. `today`, `allTime`, and what the filters offer come from every call, whatever the range says.
 */
export function buildAudit(lines: readonly AiUsageLine[], query: AuditQuery, context: { dayKey: DayKey; now: Date }): AuditView {
  const all = lines.map(masked);
  const datedLines = all.filter(isDated);
  const { dayKey } = context;
  const inRange = datedLines.filter((line) => {
    if (query.from === undefined && query.to === undefined) return true;
    const day = dayKey(line.at);
    return (query.from === undefined || day >= query.from) && (query.to === undefined || day <= query.to);
  });
  const today = dayKey(context.now.toISOString());
  const kept = inRange.filter(
    (line) => (query.provider === undefined || line.provider === query.provider) && (query.purpose === undefined || line.purpose === query.purpose) && (query.command === undefined || line.command === query.command),
  );
  const listed = kept
    .filter((line) => query.outcome === undefined || line.ok === (query.outcome === 'ok'))
    .sort((a, b) => timeOf(b.at) - timeOf(a.at));
  const first = datedLines.reduce<string | null>((earliest, line) => (earliest === null || timeOf(line.at) < timeOf(earliest) ? line.at : earliest), null);
  const sortedUnique = (values: string[]): string[] => [...new Set(values)].sort((a, b) => a.localeCompare(b));
  return {
    undated: all.length - datedLines.length,
    range: { from: query.from ?? null, to: query.to ?? null },
    totals: sumOf(inRange),
    today: sumOf(datedLines.filter((line) => dayKey(line.at) === today)),
    allTime: { ...sumOf(all), firstAt: first },
    byDay: byDayOf(inRange, dayKey),
    providers: sortedUnique(inRange.map((line) => line.provider)),
    byProvider: grouped(inRange, (line) => `${line.provider}\u0000${line.model}`, (line) => ({ provider: line.provider, model: line.model }))
      .map((group) => ({ ...group.head, ...group.sums }))
      .sort(byTokens),
    byPurpose: grouped(inRange, (line) => line.purpose, (line) => line.purpose)
      .map((group) => ({ purpose: group.head, label: PURPOSE_LABELS[group.head], ...group.sums }))
      .sort(byTokens),
    byCommand: grouped(inRange, (line) => `${line.command}\u0000${line.runId ?? ''}`, (line) => ({ command: line.command, runId: line.runId ?? null }))
      .map((group) => {
        const firstAt = group.lines.reduce((earliest, line) => (timeOf(line.at) < timeOf(earliest) ? line.at : earliest), group.lines[0].at);
        const lastAt = group.lines.reduce((latest, line) => (timeOf(line.at) > timeOf(latest) ? line.at : latest), group.lines[0].at);
        return { ...group.head, firstAt, lastAt, ...group.sums };
      })
      .sort((a, b) => timeOf(b.lastAt) - timeOf(a.lastAt)),
    rows: listed.slice((query.page - 1) * query.pageSize, query.page * query.pageSize).map(rowOf),
    total: listed.length,
    page: query.page,
    pageSize: query.pageSize,
    counts: { all: kept.length, ok: kept.filter((line) => line.ok).length, failed: kept.filter((line) => !line.ok).length },
    filters: {
      providers: sortedUnique(all.map((line) => line.provider)),
      purposes: USAGE_PURPOSES.filter((purpose) => all.some((line) => line.purpose === purpose)),
      commands: sortedUnique(all.map((line) => line.command)),
    },
  };
}

/** The Audit page's exported columns. */
export const AUDIT_CSV_HEADER = [
  'at',
  'command',
  'run',
  'purpose',
  'second_ask',
  'about',
  'provider',
  'model',
  'outcome',
  'failure',
  'status',
  'ms',
  'prompt_tokens',
  'cached_tokens',
  'completion_tokens',
  'reasoning_tokens',
  'total_tokens',
] as const;

/** One row of the page's export, under AUDIT_CSV_HEADER's columns. */
export function auditCsvRow(row: AuditRow): CsvCell[] {
  return [
    row.at,
    row.command,
    row.runId,
    row.purpose,
    row.correction,
    row.about,
    row.provider,
    row.model,
    row.ok ? 'ok' : 'failed',
    row.kind,
    row.status,
    row.ms,
    row.promptTokens,
    row.cachedTokens,
    row.completionTokens,
    row.reasoningTokens,
    row.totalTokens,
  ];
}

/** What Health shows of the tokens: today, the last 7 days (today and the six before), all time, and each provider's all-time tokens. */
export function buildUsageHealth(
  lines: readonly AiUsageLine[],
  context: { dayKey: DayKey; now: Date },
): { today: TokenSums; week: TokenSums; allTime: TokenSums; byProvider: Array<{ provider: string; totalTokens: number; calls: number }> } {
  const all = lines.map(masked);
  const datedLines = all.filter(isDated);
  const today = context.dayKey(context.now.toISOString());
  const weekStart = context.dayKey(new Date(context.now.getTime() - 6 * MS_PER_DAY).toISOString());
  return {
    today: sumOf(datedLines.filter((line) => context.dayKey(line.at) === today)),
    week: sumOf(datedLines.filter((line) => context.dayKey(line.at) >= weekStart && context.dayKey(line.at) <= today)),
    allTime: sumOf(all),
    byProvider: grouped(all, (line) => line.provider, (line) => line.provider)
      .map((group) => ({ provider: group.head, totalTokens: group.sums.totalTokens, calls: group.sums.calls }))
      .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls),
  };
}
