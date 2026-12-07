import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { redactContacts } from '../core/contacts';
import { jobGroupKey } from '../core/job-group';
import type { Annotation, PortalId } from '../core/types';
import { readResumeState } from '../matching/resume-state';
import { indiaDay, isSiteId, SITES } from '../portals/sites';
import { annotationKey, mergeAnnotations } from '../storage/annotation-store';
import type { KeptDescription } from '../storage/job-description-store';
import {
  annotationView,
  buildAiMatchHealth,
  buildAnswers,
  buildCompanies,
  buildDataset,
  buildDetail,
  buildOverview,
  buildProviders,
  buildRefreshes,
  buildRuns,
  buildSkipped,
  buildVisibility,
  facetsOf,
  filterRows,
  lastSyncBySite,
  lastSyncOf,
  narrowDataset,
  resolveRange,
  runInProgressOf,
  runsInProgressOf,
  scoredPostingOf,
  screenshotNameOf,
  siteCounts,
  sortRows,
  todayBySite,
  type DashboardData,
  type Dataset,
  type JobEntry,
  type Row,
  type RowFilter,
} from './aggregate';
import { AUDIT_CSV_HEADER, auditCsvRow, buildAudit, buildUsageHealth } from './audit';
import { contactCsvRow, contactRows, contactsCsvHeader, withMessageStates, withOutreachStates } from './contacts';
import { toCsv, type CsvCell } from './csv';
import { indexComments, postCsvRow, postDetail, postOrigins, postRows, POSTS_CSV_HEADER } from './posts';
import {
  readAnnotations,
  readApplications,
  readCompanySiteOpens,
  readDataFiles,
  readJdContacts,
  postsRunGoing,
  readLastSyncFile,
  readPerformance,
  readProfileRefreshes,
  readQa,
  readRuns,
  readRunState,
  readStatuses,
} from './records';
import { parseApplicationsQuery, parseAuditQuery, parseContactsQuery, parseOverviewQuery, parsePostsQuery, parseSiteQuery, parseSkippedQuery, resolveNames, type ApplicationsQuery } from './request-guard';
import type { DashboardDeps, Route, RouteContext } from './server';
import { computeStats, dayKeyOf } from './stats';
import {
  MAX_ADDRESS_CHARS,
  MAX_ADDRESSES,
  MAX_BATCH_BODY_BYTES,
  MAX_FLAGGED_ANSWERS,
  MAX_NUMBERS,
  MAX_TAGS,
  MAX_TEMPLATE_BODY_BYTES,
  messageNumberOf,
  parseAddEmailsBody,
  parseAddressesBody,
  parseAnnotationBody,
  parseBatchAnnotationBody,
  parseFlagBody,
  parseNumberSendBody,
  parseRemoveBody,
  parseRemoveNumbersBody,
  parseTemplateBody,
  readWriteBody,
} from './write-guard';

const MAX_ID_LENGTH = 200;

const isMissing = (err: unknown): boolean => {
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  return code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR';
};

const nowOf = (deps: DashboardDeps): Date => deps.now?.() ?? new Date();

/**
 * A read of a LinkedIn posts file that Health or the contacts pages make on the side: when the file cannot be read they carry on
 * without it (the warning names the file and the error's code, never a line), so a file that is broken does not take them down.
 */
function orFallback<T>(deps: DashboardDeps, file: string, fallback: T): (err: unknown) => T {
  return (err) => {
    const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
    deps.logger?.warn(`dashboard: ${file} could not be read (${typeof code === 'string' ? code : 'unreadable'})`);
    return fallback;
  };
}

/** Each site's run-in-progress file, as it reads now. */
const readRunStates = (deps: DashboardDeps) =>
  Promise.all(SITES.map(async (site) => ({ site: site.id, heartbeat: await readRunState(deps.dataDir, site.id) })));

/** When each site that keeps a file of its own (Indeed's `indeed-last-sync.json`) last synced: its status lines are written only on a change. */
async function lastSyncFiles(deps: DashboardDeps): Promise<Partial<Record<PortalId, string>>> {
  const read = await Promise.all(SITES.map(async (site) => [site.id, await readLastSyncFile(deps.dataDir, site.id)] as const));
  const files: Partial<Record<PortalId, string>> = {};
  for (const [site, at] of read) if (at !== null) files[site] = at;
  return files;
}

/** Each site's daily cap, from the settings. */
const dailyCaps = (deps: DashboardDeps) => deps.settings.sites.map((site) => ({ site: site.id, cap: site.maxApplicationsPerDay }));

/**
 * Reads what the application rows are made from and makes the dataset. Every request reads the files afresh, and works out the
 * resume text's hash afresh, since the owner may change the profile or the resume while the dashboard runs. A scores file that
 * is not there or is empty reads as no scores, and a line a run is still writing is left out (see JobMatchStore).
 */
async function loadDataset(deps: DashboardDeps): Promise<{ dataset: Dataset; data: DashboardData }> {
  const [records, qa, snapshots, annotationLines, companySiteOpens, matches] = await Promise.all([
    readApplications(deps.applications, deps.logger),
    readQa(deps.qaStore, deps.logger),
    readStatuses(deps.statuses, deps.logger),
    readAnnotations(deps.annotations, deps.logger),
    readCompanySiteOpens(deps.dataDir, deps.logger),
    deps.matches.latestById(),
  ]);
  const data: DashboardData = {
    records,
    qa,
    snapshots,
    annotations: mergeAnnotations(annotationLines),
    companySiteOpens,
    matches,
    resumeHash: deps.resumeHash(),
  };
  return { dataset: buildDataset(data, { now: nowOf(deps), timeZone: deps.timeZone }), data };
}

/** The query's filter, with the companies and Naukri statuses it asks for read against the names the rows have. */
function filterOf(query: ApplicationsQuery, dataset: Dataset): RowFilter {
  const companies = new Set(dataset.rows.map((row) => row.company.trim().toLowerCase()));
  const statuses = new Set(dataset.rows.flatMap((row) => (row.status?.text ? [row.status.text.trim().toLowerCase()] : [])));
  return {
    ...query.filter,
    companies: resolveNames(query.companyValues, companies),
    statuses: resolveNames(query.statusValues, statuses),
  };
}

async function overview({ deps, url, json }: RouteContext): Promise<void> {
  const query = parseOverviewQuery(url.searchParams);
  if ('error' in query) {
    json(400, { error: query.error });
    return;
  }
  const [{ dataset, data }, runs, performance, providers, states, refreshes] = await Promise.all([
    loadDataset(deps),
    readRuns(deps.runs, deps.logger),
    readPerformance(deps.performance, deps.logger),
    deps.providerState.load(),
    readRunStates(deps),
    readProfileRefreshes(deps.dataDir, deps.logger),
  ]);
  // The range is settled over every site, so a site with no data yet still gets the same period as the others.
  const range = resolveRange(dataset, query.value.from, query.value.to);
  if ('error' in range) {
    json(400, { error: range.error });
    return;
  }
  const now = nowOf(deps);
  const { portals } = query.value;
  json(
    200,
    buildOverview(narrowDataset(dataset, portals), {
      range,
      runs,
      providers,
      lastSync: lastSyncOf(data.snapshots, performance, await lastSyncFiles(deps)),
      // Over every site's records, whatever site is shown: the runs going and today's counts are facts about the tool.
      runsInProgress: runsInProgressOf(runs, states, dataset.records, now),
      today: todayBySite(dataset.records, data.companySiteOpens, dailyCaps(deps), now),
      // A site's profile refresh is about that site, so only the sites shown are listed.
      refreshes: buildRefreshes(refreshes, now).filter((refresh) => portals === undefined || portals.has(refresh.site)),
      since: query.value.since,
      portals,
      aiMinScore: deps.settings.aiMatch.minScore,
    }),
  );
}

/** The sites with their application counts for all time, for the site switch. */
async function sites({ deps, json }: RouteContext): Promise<void> {
  const { dataset } = await loadDataset(deps);
  json(200, siteCounts(dataset));
}

async function listApplications({ deps, url, json }: RouteContext): Promise<void> {
  const query = parseApplicationsQuery(url.searchParams);
  if ('error' in query) {
    json(400, { error: query.error });
    return;
  }
  const { sort, dir, page, pageSize } = query.value;
  const { dataset } = await loadDataset(deps);
  const filter = filterOf(query.value, dataset);
  const matched = sortRows(filterRows(dataset, filter), sort, dir);
  json(200, {
    rows: matched.slice((page - 1) * pageSize, page * pageSize),
    total: matched.length,
    page,
    pageSize,
    // What can be filtered on, counted over the rows of the kinds asked for.
    facets: facetsOf(filterRows(dataset, { kinds: filter.kinds, portals: filter.portals })),
    // AI_MATCH_MIN_SCORE, which the pages tone each AI score against.
    aiMinScore: deps.settings.aiMatch.minScore,
  });
}

async function applicationDetail({ deps, params, json }: RouteContext): Promise<void> {
  const id = params.id;
  if (id.length > MAX_ID_LENGTH) {
    json(404, { error: 'not found' });
    return;
  }
  const [{ dataset }, runs] = await Promise.all([loadDataset(deps), readRuns(deps.runs, deps.logger)]);
  const detail = buildDetail(dataset, id, runs);
  if (detail === undefined) {
    json(404, { error: 'not found' });
    return;
  }
  // AI_MATCH_MIN_SCORE, which the panel tones the AI's score against, as the list routes carry it.
  json(200, { ...detail, aiMinScore: deps.settings.aiMatch.minScore });
}

async function skipped({ deps, url, json }: RouteContext): Promise<void> {
  const query = parseSkippedQuery(url.searchParams);
  if ('error' in query) {
    json(400, { error: query.error });
    return;
  }
  const { dataset } = await loadDataset(deps);
  const { minScore, companySiteSites } = deps.settings.aiMatch;
  json(200, {
    ...buildSkipped(narrowDataset(dataset, query.value.portals), query.value),
    aiMinScore: minScore,
    // The sites whose company-site jobs are scored (AI_MATCH_COMPANY_SITE_JOBS), which the page names in one line.
    companySiteScored: companySiteSites,
  });
}

/**
 * The description kept for a job when a run scored it (data/job-descriptions), for the detail panel's Job description section.
 * A job with none of its own whose detail shows another posting's score (a newer posting of an opening a run scored once) gets
 * the description kept for that posting, and `from` names it; `from` is null for the job's own. A job the dashboard lists with
 * no description kept for it or for that posting (most jobs: every one scored before descriptions were kept, and every one not
 * scored) is an answer like any other, `{ text: null, at: null, from: null }`, so the page asks without the browser logging a
 * failed request; 404 is for a job the dashboard does not list. The id is checked as the detail route checks it, and only the
 * store names the file it reads.
 */
async function applicationDescription({ deps, params, json }: RouteContext): Promise<void> {
  const id = params.id;
  if (id.length > MAX_ID_LENGTH) {
    json(404, { error: 'not found' });
    return;
  }
  const { dataset } = await loadDataset(deps);
  const entry = dataset.byId.get(id);
  if (entry === undefined) {
    json(404, { error: 'not found' });
    return;
  }
  const { row } = entry;
  let kept: KeptDescription | null;
  let from: string | null = null;
  try {
    // Asked by `<site>:<job id>` of a row the dashboard lists, the key its score is found by, never by the request's id, so a
    // job's score and its description are always the same job's.
    kept = await deps.descriptions.read(`${row.portal}:${row.jobId}`);
    if (kept === null) {
      // The posting the detail's score came from, when it is another one (aggregate.ts scoredPostingOf).
      const source = scoredPostingOf(dataset, entry);
      if (source !== undefined && source !== entry) {
        kept = await deps.descriptions.read(`${source.row.portal}:${source.row.jobId}`);
        if (kept !== null) from = source.row.id;
      }
    }
  } catch (err) {
    // A folder where the file should be, or a file the dashboard may not read: the log gets the error's code, never a path.
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    deps.logger?.warn(`dashboard: a kept job description could not be read (${typeof code === 'string' ? code : 'unreadable'})`);
    json(500, { error: 'the kept description could not be read' });
    return;
  }
  if (kept === null) {
    json(200, { text: null, at: null, from: null });
    return;
  }
  // Contact details are replaced, as in every text the dashboard sends.
  json(200, { text: redactContacts(kept.text), at: kept.at, from });
}

async function companies({ deps, url, json }: RouteContext): Promise<void> {
  const query = parseSiteQuery(url.searchParams);
  if ('error' in query) {
    json(400, { error: query.error });
    return;
  }
  const { dataset } = await loadDataset(deps);
  json(200, buildCompanies(narrowDataset(dataset, query.value.portals), deps.settings.maxApplicationsPerCompany));
}

async function answers({ deps, json }: RouteContext): Promise<void> {
  const { dataset } = await loadDataset(deps);
  json(200, buildAnswers(dataset));
}

async function runs({ deps, url, json }: RouteContext): Promise<void> {
  const query = parseSiteQuery(url.searchParams);
  if ('error' in query) {
    json(400, { error: query.error });
    return;
  }
  const [records, lines, states] = await Promise.all([
    readApplications(deps.applications, deps.logger),
    readRuns(deps.runs, deps.logger),
    readRunStates(deps),
  ]);
  const rows = buildRuns(lines, records, runsInProgressOf(lines, states, records, nowOf(deps)));
  const { portals } = query.value;
  json(200, portals === undefined ? rows : rows.filter((row) => portals.has(row.portal)));
}

async function visibility({ deps, json }: RouteContext): Promise<void> {
  const [performance, refreshes, records] = await Promise.all([
    readPerformance(deps.performance, deps.logger),
    readProfileRefreshes(deps.dataDir, deps.logger),
    readApplications(deps.applications, deps.logger),
  ]);
  json(200, buildVisibility(performance, deps.profile(), { refreshes, records, now: nowOf(deps) }));
}

async function health({ deps, json }: RouteContext): Promise<void> {
  // The dataset is made as the pages' is, so the AI match block counts the scores of the jobs they show; its statuses are the
  // Naukri statuses the last sync is read from.
  const [{ dataset, data }, performance, state, files, lines, states, refreshes, resumeState, postRun, usage, commentsToday, postsGoing] = await Promise.all([
    loadDataset(deps),
    readPerformance(deps.performance, deps.logger),
    deps.providerState.load(),
    readDataFiles(deps.dataDir),
    readRuns(deps.runs, deps.logger),
    readRunStates(deps),
    readProfileRefreshes(deps.dataDir, deps.logger),
    readResumeState(deps.dataDir),
    deps.postRuns.latestFinished().catch(orFallback(deps, 'linkedin-post-runs.jsonl', null)),
    deps.aiUsage.readAll().catch(orFallback(deps, 'ai-usage.jsonl', [])),
    deps.comments.countMadeOnDay(indiaDay(nowOf(deps).toISOString())).catch(orFallback(deps, 'linkedin-comments.jsonl', 0)),
    postsRunGoing(deps.dataDir, nowOf(deps)),
  ]);
  const usageHealth = buildUsageHealth(usage, { dayKey: dayKeyOf(deps.timeZone), now: nowOf(deps) });
  const tokensByProvider = new Map(usageHealth.byProvider.map(({ provider, totalTokens }) => [provider, totalTokens]));
  const snapshots = data.snapshots;
  // The AI match and posts settings go in their own blocks below, with what the scores and the runs say, not in `config`.
  const { providers, aiMatch, posts, ...settings } = deps.settings;
  // Which sites have a run going now, from their run-in-progress files.
  const running: Partial<Record<PortalId, boolean>> = Object.fromEntries(SITES.map((site) => [site.id, false]));
  for (const run of runsInProgressOf(lines, states, [], nowOf(deps))) running[run.site] = true;
  const extra = await lastSyncFiles(deps);
  json(200, {
    providers: buildProviders(state, providers, tokensByProvider),
    // The tokens every AI call used (ai-usage.jsonl): today, the last 7 days, all time, and all time by provider.
    aiUsage: usageHealth,
    lastSync: lastSyncOf(snapshots, performance, extra),
    lastSyncBySite: lastSyncBySite(snapshots, performance, extra),
    // Each site's newest profile refresh, what it read of the profile's visibility, and what needs the owner.
    profileRefresh: buildRefreshes(refreshes, nowOf(deps)),
    files,
    // The names only: no key, no login, and nothing of the profile is ever in the settings.
    config: { ...settings, providers: providers.map(({ name }) => name) },
    running,
    dataDir: deps.dataDir,
    version: deps.version,
    // Whether applying is gated, the company-site scoring, the kept descriptions, and the resume text's facts; no hash.
    aiMatch: buildAiMatchHealth(aiMatch, { dataset, resumeHash: data.resumeHash, state: resumeState }),
    // The newest posts run that finished (a run going now, or one cut off, does not hide it), and the posts settings.
    posts: {
      // Whether a posts run is going now (its own file), apart from `running.linkedin`, which is LinkedIn's apply run.
      running: postsGoing,
      lastRun:
        postRun?.finished.event === 'finished'
          ? {
              at: postRun.finished.at,
              dryRun: postRun.started?.event === 'started' ? postRun.started.dryRun : null,
              counts: postRun.finished.counts,
              stoppedBecause: postRun.finished.stoppedBecause === undefined ? null : redactContacts(postRun.finished.stoppedBecause),
              login: postRun.finished.login,
            }
          : null,
      searches: posts.searches.map(redactContacts),
      sendEmails: posts.sendEmails,
      date: posts.date,
      // LINKEDIN_POST_COMMENTS and its two caps, with the comments made (or sent) today, India's day.
      comments: { on: posts.comments, maxPerRun: posts.commentMaxPerRun, maxPerDay: posts.commentMaxPerDay, madeToday: commentsToday },
    },
  });
}

/**
 * The LinkedIn posts the tool read, a page at a time (`view` keeps job posts, all, the ones that fit, the ones with an address,
 * the emailed ones, or the ones that are not a job; the counts of every view come with the rows); with `format=csv`, every row
 * of the view as a file. A post's addresses carry their state in the emailing.
 */
async function listPosts({ deps, url, json, send }: RouteContext): Promise<void> {
  const query = parsePostsQuery(url.searchParams);
  if ('error' in query) {
    json(400, { error: query.error });
    return;
  }
  const [lines, outbox, commentLines] = await Promise.all([
    deps.posts.readAll(),
    deps.outreach !== undefined ? deps.outreach.states() : new Map<string, string>(),
    deps.comments.readAll().catch(orFallback(deps, 'linkedin-comments.jsonl', [])),
  ]);
  const { entries, counts } = postRows(lines, outbox, deps.resumeHash(), query.value, dayKeyOf(deps.timeZone), deps.outreach !== undefined, indexComments(commentLines));
  if (query.value.format === 'csv') {
    send(200, `${BYTE_ORDER_MARK}${toCsv(POSTS_CSV_HEADER, entries.map(postCsvRow))}`, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="posts.csv"',
    });
    return;
  }
  const { page, pageSize } = query.value;
  json(200, {
    rows: entries.slice((page - 1) * pageSize, page * pageSize).map((entry) => entry.row),
    total: entries.length,
    page,
    pageSize,
    counts,
    // LINKEDIN_POST_MIN_SCORE, which the page tones a post's score against.
    aiMinScore: deps.settings.posts.minScore,
    // LINKEDIN_POST_COMMENTS: whether the next live run comments, which the page says of a post asking for a comment that has none.
    commentsOn: deps.settings.posts.comments,
  });
}

/**
 * Every AI call the tool made (ai-usage.jsonl), summed over the date range and listed a page at a time, newest first, kept by the
 * provider, purpose, command, and outcome filters; with `format=csv`, every call the filters keep as a file. A file that cannot be
 * read shows as no calls.
 */
async function audit({ deps, url, json, send }: RouteContext): Promise<void> {
  const query = parseAuditQuery(url.searchParams);
  if ('error' in query) {
    json(400, { error: query.error });
    return;
  }
  const lines = await deps.aiUsage.readAll().catch(orFallback(deps, 'ai-usage.jsonl', []));
  const context = { dayKey: dayKeyOf(deps.timeZone), now: nowOf(deps) };
  if (query.value.format === 'csv') {
    const { rows } = buildAudit(lines, { ...query.value, page: 1, pageSize: Number.MAX_SAFE_INTEGER }, context);
    send(200, `${BYTE_ORDER_MARK}${toCsv(AUDIT_CSV_HEADER, rows.map(auditCsvRow))}`, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="ai-usage.csv"',
    });
    return;
  }
  json(200, buildAudit(lines, query.value, context));
}

/** One post in full: its masked text, its openings, its addresses with their state, and its links. */
async function postDetailRoute({ deps, params, json }: RouteContext): Promise<void> {
  const id = params.id;
  const [lines, outbox, commentLines] = await Promise.all([
    deps.posts.readAll(),
    deps.outreach !== undefined ? deps.outreach.states() : new Map<string, string>(),
    deps.comments.readAll().catch(orFallback(deps, 'linkedin-comments.jsonl', [])),
  ]);
  const line = id.length > MAX_ID_LENGTH ? undefined : lines.reduce<(typeof lines)[number] | undefined>((found, candidate) => (candidate.id === id ? candidate : found), undefined);
  if (line === undefined) {
    json(404, { error: 'not found' });
    return;
  }
  json(200, {
    ...postDetail(line, outbox, deps.resumeHash(), deps.outreach !== undefined, indexComments(commentLines)),
    aiMinScore: deps.settings.posts.minScore,
    commentsOn: deps.settings.posts.comments,
  });
}

/** The mark at the front of a text file that tells a spreadsheet the text is UTF-8. Written as a code point, not as the character. */
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

const CSV_HEADER = [
  'id',
  'site',
  'title',
  'company',
  'location',
  'url',
  'applied_at',
  'kind',
  'stage',
  'status',
  'status_at',
  'match',
  'questions',
  'answer_sources',
  'follow_up',
  'starred',
  'tags',
  'note',
  'reason',
  'run',
  'dry_run',
  'ai_score',
  'ai_score_from',
] as const;

/**
 * Which resume text an AI score came from, for the exported file. Empty for a row with no score, and wherever the server cannot
 * tell: a score read only from a record (a record does not say which text it came from), and every score while the resume
 * text's hash cannot be worked out (`known` false for both).
 */
function scoreFrom(match: Row['match'], known: boolean): string | null {
  if (match === null || !known) return null;
  return match.stale ? 'earlier resume' : 'current resume';
}

/** A row as a line of the exported file; `scoreKnown` says whether the server can tell which resume text its score came from. */
function csvRow(row: Row, scoreKnown: boolean): CsvCell[] {
  const sources = (['ai', 'note', 'rule', 'cache', 'human', 'guess'] as const).filter((source) => row.sources[source] > 0).map((source) => `${source} ${row.sources[source]}`);
  return [
    row.id,
    row.portal,
    row.title,
    row.company,
    row.location,
    row.url,
    // Left empty when nothing says when the application was made (see Row.appliedDateKnown).
    row.appliedDateKnown ? row.appliedAt : null,
    row.kind,
    row.stage,
    row.status?.text,
    row.status?.at,
    row.naukri?.arsScore,
    row.questionsAsked,
    sources.join('; '),
    row.annotation?.followUpAt,
    row.annotation?.starred ?? false,
    row.annotation?.tags.join('; '),
    row.annotation?.note,
    row.reason,
    row.runId,
    row.dryRun,
    row.match?.score,
    scoreFrom(row.match, scoreKnown),
  ];
}

/** The applications table as a CSV file: every row that passes the filters, not a page of them. */
async function exportCsv({ deps, url, json, send }: RouteContext): Promise<void> {
  const query = parseApplicationsQuery(url.searchParams);
  if ('error' in query) {
    json(400, { error: query.error });
    return;
  }
  const { sort, dir } = query.value;
  const { dataset, data } = await loadDataset(deps);
  const rows = sortRows(filterRows(dataset, filterOf(query.value, dataset)), sort, dir);
  // A score's resume text can be told only for a score from the scores file (its entry keeps the line), and only while the
  // resume text's hash can be worked out.
  const scoreKnown = (row: Row): boolean => data.resumeHash !== null && dataset.byId.get(row.id)?.matchLine !== undefined;
  // A byte order mark at the front, so a spreadsheet reads the text as UTF-8.
  send(200, `${BYTE_ORDER_MARK}${toCsv(CSV_HEADER, rows.map((row) => csvRow(row, scoreKnown(row))))}`, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="applications.csv"',
  });
}

/**
 * The links, email addresses, or phone numbers found in the job descriptions the tool read (`kind`), one row per value with the jobs that
 * held it, and, for the email kind, the addresses the owner added by hand, a page at a time; with `format=csv`, every row as a
 * file. An email row carries its address's state in the emailing, and `state` keeps the addresses in play (the default), the
 * removed ones, or all.
 */
async function contacts({ deps, url, json, send }: RouteContext): Promise<void> {
  const query = parseContactsQuery(url.searchParams);
  if ('error' in query) {
    json(400, { error: query.error });
    return;
  }
  const emails = query.value.kind === 'email';
  const phones = query.value.kind === 'phone';
  // With no emailing in this dashboard no address is in it, so none is removed; the same for the numbers and the messaging.
  const [lines, states, added, messageStates, noMessages] = await Promise.all([
    readJdContacts(deps.jdContacts, deps.logger),
    emails && deps.outreach !== undefined ? deps.outreach.states() : new Map(),
    emails && deps.addedEmails !== undefined ? deps.addedEmails.latest() : undefined,
    phones && deps.whatsapp !== undefined ? deps.whatsapp.states() : new Map(),
    phones && deps.whatsapp !== undefined ? deps.whatsapp.noMessages() : new Map(),
  ]);
  // The posts are read only when a contact came from one.
  const origins = lines.some((line) => line.site === 'linkedin')
    ? postOrigins(await deps.posts.readAll().catch(orFallback(deps, 'linkedin-posts.jsonl', [])))
    : undefined;
  const rows = withMessageStates(withOutreachStates(contactRows(lines, query.value, dayKeyOf(deps.timeZone), added, origins), query.value, states), query.value, messageStates, noMessages);
  if (query.value.format === 'csv') {
    send(200, `${BYTE_ORDER_MARK}${toCsv(contactsCsvHeader(query.value.kind), rows.map(contactCsvRow))}`, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="contacts-${query.value.kind}.csv"`,
    });
    return;
  }
  const { page, pageSize } = query.value;
  json(200, { rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize });
}

/** A failure screenshot, only when a record of the tool names it and it is a plain file name in the screenshots folder. */
async function screenshot({ deps, params, json, send }: RouteContext): Promise<void> {
  const name = params.name;
  if (!/^[A-Za-z0-9_.-]+\.png$/i.test(name)) {
    json(404, { error: 'not found' });
    return;
  }
  const records = await readApplications(deps.applications, deps.logger);
  if (!records.some((record) => screenshotNameOf(record) === name)) {
    json(404, { error: 'not found' });
    return;
  }
  const folder = resolve(deps.dataDir, 'screenshots');
  const file = resolve(folder, name);
  if (!file.startsWith(folder + sep)) {
    json(404, { error: 'not found' });
    return;
  }
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch (err) {
    if (!isMissing(err)) throw err;
    json(404, { error: 'not found' });
    return;
  }
  send(200, body, { 'content-type': 'image/png' });
}

async function stats({ deps, json }: RouteContext): Promise<void> {
  const [records, qa, state] = await Promise.all([
    readApplications(deps.applications, deps.logger),
    readQa(deps.qaStore, deps.logger),
    deps.providerState.load(),
  ]);
  json(200, computeStats(records, qa, state, deps.timeZone));
}

// Changes to the annotations are made one at a time, so two requests that change the same application cannot undo each other.
let writes: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const result = writes.then(task, task);
  writes = result.catch(() => undefined);
  return result;
}

/** The answer to a request whose body was refused. A body that was too large closes the connection after the answer. */
function refuse(json: RouteContext['json'], status: number, error: string): void {
  json(status, { error }, status === 413 ? { connection: 'close' } : undefined);
}

/** Appends one line to the annotations and answers with the application's annotation as it now stands. */
async function annotate({ deps, req, params, json }: RouteContext): Promise<void> {
  const body = await readWriteBody(req);
  if (!body.ok) return refuse(json, body.status, body.error);
  const patch = parseAnnotationBody(body.value);
  if (!patch.ok) return refuse(json, patch.status, patch.error);
  if (params.id.length > MAX_ID_LENGTH) return refuse(json, 404, 'not found');

  await serialized(async () => {
    const { dataset } = await loadDataset(deps);
    const entry = dataset.byId.get(params.id);
    if (entry === undefined) return refuse(json, 404, 'not found');
    if (patch.value.discarded === true && entry.record?.status !== 'skipped') return refuse(json, 400, 'not a skipped job');
    const { portal, jobId } = entry.row;
    const at = nowOf(deps).toISOString();
    const { appliedByHand, discarded, ...fields } = patch.value;
    // A job is applied by hand or discarded, never both: each switched on clears the other, in the same line.
    const handApplied = appliedByHand === undefined ? {} : { appliedByHandAt: appliedByHand ? at : null };
    const discard = discarded === undefined ? {} : { discardedAt: discarded ? at : null };
    const clearsDiscard = appliedByHand === true ? { discardedAt: null } : {};
    const clearsHand = discarded === true ? { appliedByHandAt: null } : {};
    const lines: Annotation[] = [{ portal, jobId, at, ...fields, ...handApplied, ...discard, ...clearsDiscard, ...clearsHand }];
    // Applied by hand and discarded are the opening's, as the runner keeps them: every other skipped posting of it follows.
    const before = mergeAnnotations(await readAnnotations(deps.annotations, deps.logger));
    for (const mate of openingMates(openingIndex(dataset), entry, { appliedByHand, discarded })) {
      const change = switchFields(annotationView(before.get(annotationKey(mate.row.portal, mate.row.jobId))), { appliedByHand, discarded }, at);
      if (change !== null) lines.push({ portal: mate.row.portal, jobId: mate.row.jobId, at, ...change });
    }
    await deps.annotations.appendMany(lines);
    const merged = mergeAnnotations(await readAnnotations(deps.annotations, deps.logger)).get(annotationKey(portal, jobId));
    json(200, annotationView(merged));
  });
}

/** The skipped postings of each opening, by the runner's own key (core/job-group): site, title, and company. */
function openingIndex(dataset: Dataset): Map<string, JobEntry[]> {
  const index = new Map<string, JobEntry[]>();
  for (const entry of dataset.byId.values()) {
    const key = openingKeyOf(entry);
    if (key === undefined) continue;
    const mates = index.get(key);
    if (mates === undefined) index.set(key, [entry]);
    else mates.push(entry);
  }
  return index;
}

/** The runner's key of a skipped posting's opening, or undefined for a posting that is not skipped or has no title or no company (it stands alone). */
function openingKeyOf(entry: JobEntry): string | undefined {
  const job = entry.record?.job;
  if (entry.record?.status !== 'skipped' || job === undefined || !job.title?.trim() || !job.company?.trim()) return undefined;
  return jobGroupKey(entry.row.portal, job.title, job.company);
}

/** The other skipped postings of the entry's opening, when the patch sets or clears applied by hand or discarded; else none. */
function openingMates(index: Map<string, JobEntry[]>, entry: JobEntry, patch: { appliedByHand?: boolean; discarded?: boolean }): JobEntry[] {
  if (patch.appliedByHand === undefined && patch.discarded === undefined) return [];
  const key = openingKeyOf(entry);
  return key === undefined ? [] : (index.get(key) ?? []).filter((mate) => mate !== entry);
}

/**
 * The fields of a line that switch applied by hand and discarded as the patch says, given the annotation as it stands, each
 * switched on clearing the other; null when the patch would change neither.
 */
function switchFields(now: { appliedByHandAt: string | null; discardedAt: string | null }, patch: { appliedByHand?: boolean; discarded?: boolean }, at: string): Partial<Annotation> | null {
  const fields: Partial<Annotation> = {};
  if (patch.appliedByHand !== undefined && patch.appliedByHand !== (now.appliedByHandAt !== null)) {
    fields.appliedByHandAt = patch.appliedByHand ? at : null;
    if (patch.appliedByHand && now.discardedAt !== null) fields.discardedAt = null;
  }
  if (patch.discarded !== undefined && patch.discarded !== (now.discardedAt !== null)) {
    fields.discardedAt = patch.discarded ? at : null;
    if (patch.discarded && now.appliedByHandAt !== null) fields.appliedByHandAt = null;
  }
  return Object.keys(fields).length > 0 ? fields : null;
}

/**
 * Changes many applications at once: `{ ids, patch }` (see parseBatchAnnotationBody). Each job's line is worked out from its own
 * annotation as it stands, so `addTags` and `removeTags` change each job's own tags; a job the patch would change nothing in, one
 * that would pass 12 tags, an id that is not known, and (for a discard) a job that is not a skipped one are passed over with why.
 * A discard or an applied-by-hand mark, or its undoing, goes to every skipped posting of the job's opening, which `changed` counts. Every line goes out in one append, inside the same
 * serialization as the one-job route. Answers `{ changed, passedOver: [{ id, why }] }`.
 */
async function annotateMany({ deps, req, json }: RouteContext): Promise<void> {
  const body = await readWriteBody(req, { maxBytes: MAX_BATCH_BODY_BYTES });
  if (!body.ok) return refuse(json, body.status, body.error);
  const request = parseBatchAnnotationBody(body.value);
  if (!request.ok) return refuse(json, request.status, request.error);
  const { ids, patch } = request.value;

  await serialized(async () => {
    const { dataset } = await loadDataset(deps);
    const annotations = mergeAnnotations(await readAnnotations(deps.annotations, deps.logger));
    const at = nowOf(deps).toISOString();
    const lines: Annotation[] = [];
    const passedOver: Array<{ id: string; why: string }> = [];
    const index = openingIndex(dataset);
    const named = new Set(ids);
    // The jobs a line is already written for as another posting's opening mate, so none gets two.
    const written = new Set<string>();
    for (const id of ids) {
      const entry = id.length > MAX_ID_LENGTH ? undefined : dataset.byId.get(id);
      if (entry === undefined) {
        passedOver.push({ id, why: 'not found' });
        continue;
      }
      if (patch.discarded === true && entry.record?.status !== 'skipped') {
        passedOver.push({ id, why: 'not a skipped job' });
        continue;
      }
      const { portal, jobId } = entry.row;
      const now = annotationView(annotations.get(annotationKey(portal, jobId)));
      const line: Annotation = { portal, jobId, at };
      let changes = false;
      if (patch.stage !== undefined && patch.stage !== now.stage) {
        line.stage = patch.stage;
        changes = true;
      }
      if (patch.followUpAt !== undefined && patch.followUpAt !== now.followUpAt) {
        line.followUpAt = patch.followUpAt;
        changes = true;
      }
      if (patch.starred !== undefined && (patch.starred === true) !== now.starred) {
        line.starred = patch.starred;
        changes = true;
      }
      if (patch.appliedByHand !== undefined && patch.appliedByHand !== (now.appliedByHandAt !== null)) {
        line.appliedByHandAt = patch.appliedByHand ? at : null;
        if (patch.appliedByHand && now.discardedAt !== null) line.discardedAt = null;
        changes = true;
      }
      if (patch.discarded !== undefined && patch.discarded !== (now.discardedAt !== null)) {
        line.discardedAt = patch.discarded ? at : null;
        if (patch.discarded && now.appliedByHandAt !== null) line.appliedByHandAt = null;
        changes = true;
      }
      if (patch.addTags !== undefined || patch.removeTags !== undefined) {
        const gone = new Set((patch.removeTags ?? []).map((tag) => tag.toLowerCase()));
        let tags = now.tags.filter((tag) => !gone.has(tag.toLowerCase()));
        const have = new Set(tags.map((tag) => tag.toLowerCase()));
        for (const tag of patch.addTags ?? []) {
          if (have.has(tag.toLowerCase())) continue;
          have.add(tag.toLowerCase());
          tags = [...tags, tag];
        }
        if (tags.length > MAX_TAGS) {
          passedOver.push({ id, why: `it would have more than ${MAX_TAGS} tags` });
          continue;
        }
        if (tags.length !== now.tags.length || tags.some((tag, index) => tag !== now.tags[index])) {
          line.tags = tags.length > 0 ? tags : null;
          changes = true;
        }
      }
      // The other skipped postings of the opening follow a discard or an applied-by-hand mark, unless they are named here too.
      const mateLines: Annotation[] = [];
      for (const mate of openingMates(index, entry, patch)) {
        const mateKey = annotationKey(mate.row.portal, mate.row.jobId);
        if (named.has(mate.row.id) || written.has(mateKey)) continue;
        const change = switchFields(annotationView(annotations.get(mateKey)), patch, at);
        if (change === null) continue;
        written.add(mateKey);
        mateLines.push({ portal: mate.row.portal, jobId: mate.row.jobId, at, ...change });
      }
      if (!changes && mateLines.length === 0) {
        passedOver.push({ id, why: 'already so' });
        continue;
      }
      if (changes) lines.push(line);
      lines.push(...mateLines);
    }
    await deps.annotations.appendMany(lines);
    json(200, { changed: lines.length, passedOver });
  });
}

/** Flags an answer as wrong, or takes the flag off. The bot leaves a flagged answer out of its cache at its next start. */
async function flagAnswer({ deps, req, json }: RouteContext): Promise<void> {
  const body = await readWriteBody(req);
  if (!body.ok) return refuse(json, body.status, body.error);
  const flag = parseFlagBody(body.value);
  if (!flag.ok) return refuse(json, flag.status, flag.error);
  const { applicationId, questionKey, wrong } = flag.value;

  await serialized(async () => {
    const { dataset } = await loadDataset(deps);
    const entry = dataset.byId.get(applicationId);
    if (entry === undefined) return refuse(json, 404, 'application not found');
    // Only a question that was asked in the application can be flagged, so nothing else is ever written as a key.
    if (!(dataset.qaByApplication.get(applicationId) ?? []).some((answer) => answer.question.key === questionKey)) {
      return refuse(json, 404, 'question not found');
    }
    const { portal, jobId } = entry.row;
    const merged = mergeAnnotations(await readAnnotations(deps.annotations, deps.logger)).get(annotationKey(portal, jobId));
    const flagged = annotationView(merged).wrongQa;
    if (wrong === flagged.includes(questionKey)) return json(200, annotationView(merged));
    const next = wrong ? [...flagged, questionKey] : flagged.filter((key) => key !== questionKey);
    if (next.length > MAX_FLAGGED_ANSWERS) return refuse(json, 400, 'too many answers flagged');
    await deps.annotations.append({ portal, jobId, at: nowOf(deps).toISOString(), wrongQa: next.length > 0 ? next : null });
    json(200, annotationView(mergeAnnotations(await readAnnotations(deps.annotations, deps.logger)).get(annotationKey(portal, jobId))));
  });
}

/** The site a sync request names, Naukri when it names none (the requests from before the sites), or an error to answer with. */
function syncSiteOf(named: unknown, deps: DashboardDeps): { site: PortalId } | { error: string } {
  if (named === undefined || named === null || named === '') return { site: 'naukri' };
  if (typeof named !== 'string' || !isSiteId(named)) return { error: 'invalid site' };
  if (deps.sync[named] === undefined) return { error: 'this site has no sync' };
  return { site: named };
}

/**
 * Starts one site's sync in this process. The body is empty (Naukri's, as before the sites) or `{ "site": "indeed" }`. Not
 * while a run of that site is going: both would use its one saved browser profile. A run of another site does not matter.
 */
async function startSync({ deps, req, json }: RouteContext): Promise<void> {
  const body = await readWriteBody(req, { allowEmpty: true });
  if (!body.ok) return refuse(json, body.status, body.error);
  const value = body.value;
  if (value !== undefined && (typeof value !== 'object' || value === null || Array.isArray(value))) return refuse(json, 400, 'the body must be an object');
  if (value !== undefined && Object.keys(value).some((key) => key !== 'site')) return refuse(json, 400, 'the body may only name a site');
  const chosen = syncSiteOf((value as { site?: unknown } | undefined)?.site, deps);
  if ('error' in chosen) return refuse(json, 400, chosen.error);
  const { site } = chosen;
  const [lines, heartbeat] = await Promise.all([readRuns(deps.runs, deps.logger), readRunState(deps.dataDir, site)]);
  if (runInProgressOf(lines, heartbeat, [], nowOf(deps)) !== null) {
    json(409, { running: true, runInProgress: true, site });
    return;
  }
  if (!deps.sync[site]?.start()) {
    json(409, { running: true, site });
    return;
  }
  json(202, { started: true, site });
}

/** How one site's sync is going (`?site=`, Naukri when left out). */
function syncStatus({ deps, url, json }: RouteContext): void {
  const chosen = syncSiteOf(url.searchParams.get('site') ?? undefined, deps);
  if ('error' in chosen) return refuse(json, 400, chosen.error);
  const runner = deps.sync[chosen.site];
  if (runner === undefined) return refuse(json, 400, 'this site has no sync');
  json(200, runner.status());
}

/** A write body for the emailing routes: an object with only the given keys (an empty body reads as `{}`). */
async function emailBody(req: RouteContext['req'], allowed: readonly string[]): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const body = await readWriteBody(req, { allowEmpty: true });
  if (!body.ok) return body;
  const value = body.value ?? {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, status: 400, error: 'the body must be an object' };
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  if (extra !== undefined) return { ok: false, status: 400, error: `the body may not hold ${extra}` };
  return { ok: true, value: value as Record<string, unknown> };
}

const addressOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' && value.length <= MAX_ADDRESS_CHARS ? value.trim() : undefined;

/** The Emails page's emailing: its setup, the job going, the counts, and the written emails. */
async function emailsView({ deps, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  json(200, await deps.outreach.view());
}

/** Starts writing an email for every address that has none (202), unless a job is going or an address is being changed (409). */
async function emailsWrite({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  const body = await emailBody(req, []);
  if (!body.ok) return refuse(json, body.status, body.error);
  const result = await deps.outreach.write();
  if ('error' in result) return refuse(json, 409, result.error);
  json(202, result);
}

/** Starts sending every ticked email (202); what is missing, or a job going, is 400 with what to do. */
async function emailsSend({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  const body = await emailBody(req, []);
  if (!body.ok) return refuse(json, body.status, body.error);
  const result = await deps.outreach.send();
  if ('error' in result) return refuse(json, 400, result.error);
  json(202, result);
}

/** Stops the job going after the email being written or sent. */
async function emailsStop({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  const body = await emailBody(req, []);
  if (!body.ok) return refuse(json, body.status, body.error);
  deps.outreach.stop();
  json(200, { stopping: true });
}

/** Sends one written email (the first, or `{ address }`'s) to the owner's own address, marked as a test. */
async function emailsTest({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  const body = await emailBody(req, ['address']);
  if (!body.ok) return refuse(json, body.status, body.error);
  const address = body.value.address === undefined ? undefined : addressOf(body.value.address);
  if (body.value.address !== undefined && address === undefined) return refuse(json, 400, 'the address must be a short text');
  const result = await deps.outreach.test(address);
  if ('error' in result) return refuse(json, 400, result.error);
  json(200, result);
}

/**
 * Ticks one written email in or out: `{ address, send }`, or several: `{ addresses, send }` (1 to 100), which answers
 * `{ changed, refused: [{ address, why }] }`, each address changed on its own so one that cannot be never stops the others.
 */
async function emailsDraft({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  const body = await emailBody(req, ['address', 'addresses', 'send']);
  if (!body.ok) return refuse(json, body.status, body.error);
  if (body.value.addresses !== undefined) {
    if (body.value.address !== undefined) return refuse(json, 400, 'name one address or a list, not both');
    const list = body.value.addresses;
    if (!Array.isArray(list) || list.length === 0) return refuse(json, 400, 'addresses must be a list of at least one address');
    if (list.length > MAX_ADDRESSES) return refuse(json, 400, `at most ${MAX_ADDRESSES} addresses a request`);
    if (typeof body.value.send !== 'boolean') return refuse(json, 400, 'send must be true or false');
    const send = body.value.send;
    const addresses = new Set<string>();
    for (const item of list) {
      const address = addressOf(item);
      if (address === undefined) return refuse(json, 400, 'each address must be a short text');
      addresses.add(address.toLowerCase());
    }
    let changed = 0;
    const refused: Array<{ address: string; why: string }> = [];
    for (const address of addresses) {
      const result = await deps.outreach.setSend(address, send);
      if ('error' in result) refused.push({ address, why: result.error });
      else changed += 1;
    }
    return json(200, { changed, refused });
  }
  const address = addressOf(body.value.address);
  if (address === undefined) return refuse(json, 400, 'the body must name an address');
  if (typeof body.value.send !== 'boolean') return refuse(json, 400, 'send must be true or false');
  const result = await deps.outreach.setSend(address, body.value.send);
  if ('error' in result) return refuse(json, 400, result.error);
  json(200, result);
}

/**
 * Removes addresses from the emailing, or puts them back: `{ addresses, removed }`. Answers how many changed and each address
 * refused with why; 409 while a job is going.
 */
async function emailsRemove({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  const body = await readWriteBody(req);
  if (!body.ok) return refuse(json, body.status, body.error);
  const change = parseRemoveBody(body.value);
  if (!change.ok) return refuse(json, change.status, change.error);
  const result = await deps.outreach.setRemoved(change.value.addresses, change.value.removed);
  if ('error' in result) return refuse(json, 409, result.error);
  json(200, result);
}

/**
 * Adds addresses by hand, or gives ones added before new details: `{ addresses, name?, company?, role? }`. Answers how many were
 * added and changed and each address refused with why; 409 while a job is going.
 */
async function emailsAdd({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  const body = await readWriteBody(req);
  if (!body.ok) return refuse(json, body.status, body.error);
  const input = parseAddEmailsBody(body.value);
  if (!input.ok) return refuse(json, input.status, input.error);
  const result = await deps.outreach.add(input.value);
  if ('error' in result) return refuse(json, 409, result.error);
  json(200, result);
}

/**
 * Deletes addresses added by hand: `{ addresses }`. Answers how many were deleted, each address refused with why, and the ones
 * deleted that stay listed because a job description holds them too; 409 while a job is going.
 */
async function emailsDelete({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  const body = await readWriteBody(req);
  if (!body.ok) return refuse(json, body.status, body.error);
  const input = parseAddressesBody(body.value);
  if (!input.ok) return refuse(json, input.status, input.error);
  const result = await deps.outreach.deleteAdded(input.value.addresses);
  if ('error' in result) return refuse(json, 409, result.error);
  json(200, result);
}

/**
 * Forget this email: `{ addresses }` (1 to 100). Clears the email the template wrote, in place of the AI, for each address found
 * in a job description whose email is not sent, so the next Write emails hands it to the AI; every other address is refused
 * with why. 409 while a job is going.
 */
async function emailsForget({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  const body = await readWriteBody(req);
  if (!body.ok) return refuse(json, body.status, body.error);
  const input = parseAddressesBody(body.value);
  if (!input.ok) return refuse(json, input.status, input.error);
  const result = await deps.outreach.forget(input.value.addresses);
  if ('error' in result) return refuse(json, 409, result.error);
  json(200, result);
}

/** The owner's template as the Emails page edits it: its path, its text, the example to start from, and whether it can be used. */
async function emailsTemplate({ deps, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  json(200, await deps.outreach.template());
}

/**
 * Saves the template's text, `{ text, opened? }`, to the file EMAIL_TEMPLATE_PATH names: the request carries text, never a path.
 * Answers whether Write emails can use it; 409 when `opened` is given and the file is no longer that text; 500 with why when
 * the file cannot be written.
 */
async function emailsSaveTemplate({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.outreach === undefined) return refuse(json, 404, 'emailing is not set up in this dashboard');
  const body = await readWriteBody(req, { maxBytes: MAX_TEMPLATE_BODY_BYTES });
  if (!body.ok) return refuse(json, body.status, body.error);
  const input = parseTemplateBody(body.value);
  if (!input.ok) return refuse(json, input.status, input.error);
  const result = await deps.outreach.saveTemplate(input.value.text, input.value.opened);
  if ('changed' in result) return refuse(json, 409, result.changed);
  if ('error' in result) return refuse(json, 500, result.error);
  json(200, { saved: true, ok: result.ok, problem: result.problem });
}

const NO_WHATSAPP = 'WhatsApp messaging is not set up in this dashboard';

/** The Phones page's messaging: its setup, the job going, the counts, and the written messages. */
async function whatsappView({ deps, json }: RouteContext): Promise<void> {
  if (deps.whatsapp === undefined) return refuse(json, 404, NO_WHATSAPP);
  json(200, await deps.whatsapp.view());
}

/** Starts writing a message for every number that has none (202), unless a job is going or a number is being changed (409). */
async function whatsappWrite({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.whatsapp === undefined) return refuse(json, 404, NO_WHATSAPP);
  const body = await emailBody(req, []);
  if (!body.ok) return refuse(json, body.status, body.error);
  const result = await deps.whatsapp.write();
  if ('error' in result) return refuse(json, 409, result.error);
  json(202, result);
}

/** Starts sending every ticked message (202); what is missing, or a job going, is 400 with what to do. */
async function whatsappSend({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.whatsapp === undefined) return refuse(json, 404, NO_WHATSAPP);
  const body = await emailBody(req, []);
  if (!body.ok) return refuse(json, body.status, body.error);
  const result = await deps.whatsapp.send();
  if ('error' in result) return refuse(json, 400, result.error);
  json(202, result);
}

/** Stops the job going after the message being written or sent. */
async function whatsappStop({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.whatsapp === undefined) return refuse(json, 404, NO_WHATSAPP);
  const body = await emailBody(req, []);
  if (!body.ok) return refuse(json, body.status, body.error);
  deps.whatsapp.stop();
  json(200, { stopping: true });
}

/** Sends one written message (the number's, or the first unsent) and the resume to the owner's own number: `{ number? }`. */
async function whatsappTest({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.whatsapp === undefined) return refuse(json, 404, NO_WHATSAPP);
  const body = await emailBody(req, ['number']);
  if (!body.ok) return refuse(json, body.status, body.error);
  const number = body.value.number === undefined ? undefined : messageNumberOf(body.value.number);
  if (body.value.number !== undefined && number === undefined) return refuse(json, 400, 'the number must be a + and 8 to 15 digits');
  const result = await deps.whatsapp.test(number);
  if ('error' in result) return refuse(json, 400, result.error);
  json(200, result);
}

/**
 * Ticks one written message in or out: `{ number, send }`, or several: `{ numbers, send }` (1 to 200), which answers
 * `{ changed, refused: [{ number, why }] }`, each number changed on its own so one that cannot be never stops the others.
 */
async function whatsappDraft({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.whatsapp === undefined) return refuse(json, 404, NO_WHATSAPP);
  const body = await readWriteBody(req);
  if (!body.ok) return refuse(json, body.status, body.error);
  if (typeof body.value === 'object' && body.value !== null && !Array.isArray(body.value) && 'numbers' in body.value) {
    const { numbers: list, send, ...extra } = body.value as Record<string, unknown>;
    if (Object.keys(extra).length > 0) return refuse(json, 400, 'a list of numbers takes only numbers and send');
    if (!Array.isArray(list) || list.length === 0) return refuse(json, 400, 'numbers must be a list of at least one number');
    if (list.length > MAX_NUMBERS) return refuse(json, 400, `at most ${MAX_NUMBERS} numbers a request`);
    if (typeof send !== 'boolean') return refuse(json, 400, 'send must be true or false');
    const numbers = new Set<string>();
    for (const item of list) {
      const number = messageNumberOf(item);
      if (number === undefined) return refuse(json, 400, 'each number must be a + and 8 to 15 digits');
      numbers.add(number);
    }
    let changed = 0;
    const refused: Array<{ number: string; why: string }> = [];
    for (const number of numbers) {
      const result = await deps.whatsapp.setSend(number, send);
      if ('error' in result) refused.push({ number, why: result.error });
      else changed += 1;
    }
    return json(200, { changed, refused });
  }
  const input = parseNumberSendBody(body.value);
  if (!input.ok) return refuse(json, input.status, input.error);
  const result = await deps.whatsapp.setSend(input.value.number, input.value.send);
  if ('error' in result) return refuse(json, 400, result.error);
  json(200, result);
}

/**
 * Removes numbers from the messaging, or puts them back: `{ numbers, removed }`. Answers how many changed and each number refused
 * with why; 409 while a job is going.
 */
async function whatsappRemove({ deps, req, json }: RouteContext): Promise<void> {
  if (deps.whatsapp === undefined) return refuse(json, 404, NO_WHATSAPP);
  const body = await readWriteBody(req);
  if (!body.ok) return refuse(json, body.status, body.error);
  const change = parseRemoveNumbersBody(body.value);
  if (!change.ok) return refuse(json, change.status, change.error);
  const result = await deps.whatsapp.setRemoved(change.value.numbers, change.value.removed);
  if ('error' in result) return refuse(json, 409, result.error);
  json(200, result);
}

/**
 * The routes. The shapes of the answers are the interfaces in aggregate.ts (Overview, Row, Detail, CompanyRow, AnswerGroup,
 * RunRow, Visibility, ProviderRow, and SiteRefresh for the health route's profile refreshes) and sync-runner.ts (SyncStatus).
 * What a request may carry:
 *
 * - `GET /api/sites`: the sites with their application counts for all time.
 * - `site=<id>` (naukri or indeed) on the overview, applications, export, skipped, companies, and runs routes keeps one site's
 *   rows; any other value is 400 `invalid site`. Left out, every site is listed together.
 * - `GET /api/overview?from&to&since`: days as YYYY-MM-DD; `to` is today and `from` the first day with data unless given.
 *   `since` is an ISO time (anything else is a 400, `invalid since`): the answer then carries `since` (`at`, and what came after
 *   it: `applications` live ones, `recruiterActions` applications with a recruiter action dated after it, `runs` finished).
 *   The answer also carries `calendar` (`from` and a count per `day` from it to today: 26 weeks, whatever the range),
 *   `replies` (all time: `bySite`, `byScore` in the bands 85-100, 70-84, 50-69, 0-49, `unscored`, `aiMinScore`), and a `url` on
 *   each attention item about an application.
 * - `GET /api/applications` and `GET /api/export.csv`: `search`, `kind` (application, unknown, site_only, failed, skipped;
 *   `naukri_only` still reads as site_only;
 *   several with commas; the real applications when left out), `stage`, `status` (the site's newest status text), `company`,
 *   `run`, `source` (ai, rule, cache, human), `from`, `to`, `matchMin` and `matchBelow` (Naukri's own match, 0 to 100: at least
 *   `matchMin`, under `matchBelow`; a row with no match score passes neither), `questions` (yes or
 *   no), `starred` (yes or no), `followUp=due`, `aiMin` and `aiMax` (the AI score, whole numbers 0 to 100, `aiMin` no more than
 *   `aiMax`; a row with no score passes neither), `ai` (scored or unscored), `sort` (appliedAt, title, company, location, stage,
 *   match, questions, followUp, statusAt, aiScore), `dir`, `page`, `pageSize` (50, at most 200). A list filter takes a value
 *   more than once or several split by commas; a company or status the data has counts as one name even when it holds a comma
 *   ("Acme, Inc."). The export ignores `page` and `pageSize`. The list's answer carries `aiMinScore` (AI_MATCH_MIN_SCORE).
 * - `GET /api/applications/:id`: the id as in a row, for example `naukri:123456`. The answer carries `aiMinScore`
 *   (AI_MATCH_MIN_SCORE) beside the detail. Its `match` is the job's own score, or for a job with none, the newest score among
 *   the postings of its Skipped row, with `from: { applicationId }` naming the posting (null for the job's own).
 * - `GET /api/applications/:id/description`: the description kept when a run scored the job, `{ text, at, from }`, its contact
 *   details replaced; for a job with none of its own, the one kept for the posting its detail's score came from, which `from`
 *   names (null for the job's own); `{ text: null, at: null, from: null }` for a job the dashboard lists with neither kept; 404
 *   for a job it does not list; 500 when the kept file cannot be read.
 * - `GET /api/skipped`: the jobs the tool skipped (the jobs a dry run would have applied to left out; a dry run's other skips,
 *   its company-site scores among them, are listed), one row per opening: the postings of one site, title,
 *   and company skipped for the same reason are one row (SkippedJob), and the counts, the paging, and every filter go by rows.
 *   `state` (pending, the default, applied, or discarded; `counts` holds all three), `reason` (reason keys such as external_apply or company_cap, several with
 *   commas), `search`, `from`, `to` (the day of the row's newest skip), `scoreMin` and `scoreMax` (the row's AI score, as
 *   `aiMin` and `aiMax` are), `scored` (yes or no), `sort` (skippedAt, title, company, postedAt, score), `dir`, `page`,
 *   `pageSize` (50, at most 200). The answer carries `aiMinScore` and `companySiteScored` (AI_MATCH_COMPANY_SITE_JOBS).
 * - `POST /api/applications/:id/annotation` also takes `discarded: true|false` (true clears a by-hand mark; `appliedByHand: true`
 *   clears a discard). `POST /api/applications/annotations` takes `{ ids: [1 to 500], patch: { stage?, starred?, followUpAt?,
 *   appliedByHand?, discarded?, addTags?, removeTags? } }` (a body of up to 700 KB) and answers `{ changed, passedOver: [{ id,
 *   why }] }`; the tags are merged into each job's own list, and every line is written in one append.
 * - `POST /api/applications/:id/annotation`, `POST /api/qa/flag`, `POST /api/sync`: they need the `X-Requested-With:
 *   job-auto-applier` header and a JSON body of at most 16 KB (see write-guard.ts). `POST /api/sync` takes `{}` (Naukri) or
 *   `{ "site": "indeed" }`; an unknown site is 400. A site's sync is refused with 409 when that site's sync is running
 *   (`{ running: true }`) or a run of that site is in progress (`{ running: true, runInProgress: true }`).
 * - `GET /api/sync/status?site=<id>`: one site's sync (Naukri when left out).
 * - `GET /api/emails/outreach`: the Emails page's emailing (email/dashboard-outreach.ts OutreachView); no password is ever in it.
 * - `POST /api/emails/write`, `/send`, `/stop` take `{}`; `POST /api/emails/test` takes `{}` or `{ "address": ... }`; `POST
 *   /api/emails/draft` takes `{ "address": ..., "send": true|false }` or `{ "addresses": [...], "send" }` (1 to 100; answers `{
 *   changed, refused: [{ address, why }] }`). Write is 409 while a job is going or an address is being
 *   changed; send, test, and draft are 400 with what to do when something is missing.
 * - `POST /api/emails/remove` takes `{ "addresses": [...], "removed": true|false }` (1 to 100 addresses): true removes them
 *   from the emailing, false puts them back. It answers `{ changed, refused: [{ address, why }] }`, and is 409 while a job is
 *   going.
 * - `POST /api/emails/add` takes `{ "addresses": [...], "name"?, "company"?, "role"? }` (1 to 100 addresses; a name with one
 *   only) and answers `{ added, updated, refused: [{ address, why }] }`; `POST /api/emails/delete` takes `{ "addresses": [...] }`
 *   (the ones added by hand) and answers `{ deleted, refused: [{ address, why }], kept: [addresses] }`, `kept` naming the ones
 *   deleted that stay listed because a job description on any site holds them too and the page writes to them as found
 *   (removed, or still refused if Gmail refused them for good); a no-reply or support kind is cleared instead, as one only
 *   added by hand is. Both are 409 while a job is going.
 * - `POST /api/emails/forget` takes `{ "addresses": [...] }` (1 to 100 addresses) and clears the email of each whose email the
 *   template wrote in place of the AI (found in a job description, not added by hand) and that is not sent (a draft, refused
 *   for now, or left out), so the next Write emails hands it to the AI. It answers `{ forgotten, refused: [{ address, why }] }`
 *   (why: `not an email your template wrote for an address found in a job description`; `already emailed, or may have been` for
 *   one emailed, being sent, or that may have been; `Gmail refused this address for good` for one Gmail refused for good), and
 *   is 409 while a job is going. A written email's
 *   `forgettable` in the outreach view says whether it can be forgotten.
 * - `GET /api/emails/template`: the owner's template (email/dashboard-outreach.ts OutreachService.template), `{ path, exists,
 *   text, example, ok, problem }`: `text` is the file's text (null when there is none or it cannot be read), `example` the text
 *   of the shipped profile/email-template.example.txt (null when it cannot be read), and `ok` and `problem` say whether Write
 *   emails can use the template. `POST /api/emails/template` takes `{ "text": ..., "opened"?: ... }` (each at most 10,000
 *   characters, the text with no NUL, in a body of at most 128 KB) and writes the text to the file EMAIL_TEMPLATE_PATH names,
 *   never to a path a request names, the file it replaces kept as `<file>.previous`. `opened` is the text the page opened the
 *   file with (null when there was none): when the file is no longer that text (line endings aside), nothing is written and the
 *   answer is 409 with what to do. It answers `{ saved: true, ok, problem }` (a text that cannot be used yet is saved all the
 *   same), or 500 with why when the file cannot be written. It is allowed while a job is going: Write emails reads the template
 *   when it is pressed.
 * - `GET /api/whatsapp/outreach`: the Phones page's messaging (whatsapp/dashboard-outreach.ts WhatsAppView): `setup` (`linked`: what the
 *   last opening of WhatsApp in this process found, null before any; `resume`, `attachResume`, `maxPerDay`, `sentToday`), `status`,
 *   `counts` (`waiting` and each outbox state), and `drafts` (the written messages with their numbers whole; removed ones left out).
 * - `POST /api/whatsapp/write`, `/send`, `/stop` take `{}`; `POST /api/whatsapp/test` takes `{}` or `{ "number": ... }` (the number whose
 *   message is sent to the owner's own number; changes nothing in the outbox); `POST /api/whatsapp/draft` takes `{ "number": ...,
 *   "send": true|false }` or `{ "numbers": [...], "send" }` (1 to 200; answers `{ changed, refused: [{ number, why }] }`); `POST /api/whatsapp/remove` takes `{ "numbers": [...], "removed": true|false }` (1 to 200 numbers, each a
 *   `+` and 8 to 15 digits) and answers `{ changed, refused: [{ number, why }] }`. Write is 409 while a job is going or a number is
 *   being changed; send, test, and draft are 400 with what to do when something is missing; remove is 409 while a job is going.
 * - `GET /api/contacts`: `kind` (link, email, or phone), `site`, `from`, `to`, `search`, `page`, `pageSize`, `format=csv`, and, for
 *   the email and phone rows, `state` (active, the default, removed, or all). A phone row's `state` is its number's state in the
 *   WhatsApp messaging: an outbox state, `waiting`, or null for a number that gets no message. An email row's `outreach` is its address's state in the
 *   emailing, `added` the details of an address added by hand, `foundToo` whether a job description on any site holds it,
 *   whatever `site` asks for, and `writesAsFound` whether the page writes to it as found there (not for a no-reply or support
 *   kind of address; see contacts.ts ContactRow); an address added by hand is listed whatever `site` asks for. A job of site
 *   `linkedin` is a LinkedIn job (its id `linkedin:<numeric job id>`, an application of its own) or a LinkedIn post: the id is looked
 *   up among the posts first, and a post carries `post: true`, with `postUrl` and `author` when it is in linkedin-posts.jsonl.
 * - `GET /api/posts`: `view` (jobs, the default, all, fit, address, emailed, not_job, or comment), `search`, `from`, `to` (the days the
 *   post was read), `scoreMin`, `scoreMax`, `scored`, `sort` (readAt or score), `dir`, `page`, `pageSize`, `format=csv`. It answers
 *   `{ rows, total, page, pageSize, counts: { jobs, all, fit, address, emailed, notJob, comment }, aiMinScore,
 *   commentsOn }`; the counts follow every filter but `view`. A row's `asks` is the words a fitting opening asks people to write in a
 *   comment and `comment` the newest line of linkedin-comments.jsonl for the post's id, else its text (`result`, `at`, `text`,
 *   `detail`), both null when none; `commentsOn` is LINKEDIN_POST_COMMENTS, and the detail carries it too. A post's text and the AI's words are masked; its addresses are listed in `emails` with their state in
 *   the emailing (see posts.ts). `GET /api/posts/:id` is one post in full (404 when unknown). Health's `posts` block holds the
 *   newest finished posts run, the posts settings, and `comments` (`on`, `maxPerRun`, `maxPerDay`, and `madeToday`).
 * - `GET /api/audit`: `from`, `to` (the days the call was made), `provider`, `command`, `purpose` (answer, guess, note, email,
 *   whatsapp, match, company_site_match, post, test, or other), `outcome` (ok or failed), `page`, `pageSize`, `format=csv` (`ai-usage.csv`,
 *   every call the filters keep). It answers the calls of ai-usage.jsonl summed over the range (`totals`, `byDay` with a split
 *   by provider, `byProvider`, `byPurpose`, `byCommand`), `today` and `allTime` over every call, and `rows`, `total`, `page`,
 *   `pageSize` for the calls the four filters keep, with `counts` by outcome and the `filters` the page can offer (see audit.ts).
 *   Health's `aiUsage` block holds the tokens of today, the last 7 days, and all time, and each provider row has its all-time
 *   `tokens`.
 */
export const ROUTES: Route[] = [
  { method: 'GET', pattern: /^\/api\/overview$/, handler: overview },
  { method: 'GET', pattern: /^\/api\/sites$/, handler: sites },
  { method: 'GET', pattern: /^\/api\/applications$/, handler: listApplications },
  { method: 'GET', pattern: /^\/api\/applications\/(?<id>[^/]+)$/, handler: applicationDetail },
  { method: 'GET', pattern: /^\/api\/applications\/(?<id>[^/]+)\/description$/, handler: applicationDescription },
  { method: 'POST', pattern: /^\/api\/applications\/(?<id>[^/]+)\/annotation$/, handler: annotate },
  { method: 'POST', pattern: /^\/api\/applications\/annotations$/, handler: annotateMany },
  { method: 'POST', pattern: /^\/api\/qa\/flag$/, handler: flagAnswer },
  { method: 'POST', pattern: /^\/api\/sync$/, handler: startSync },
  { method: 'GET', pattern: /^\/api\/sync\/status$/, handler: syncStatus },
  { method: 'GET', pattern: /^\/api\/emails\/outreach$/, handler: emailsView },
  { method: 'POST', pattern: /^\/api\/emails\/write$/, handler: emailsWrite },
  { method: 'POST', pattern: /^\/api\/emails\/send$/, handler: emailsSend },
  { method: 'POST', pattern: /^\/api\/emails\/stop$/, handler: emailsStop },
  { method: 'POST', pattern: /^\/api\/emails\/test$/, handler: emailsTest },
  { method: 'POST', pattern: /^\/api\/emails\/draft$/, handler: emailsDraft },
  { method: 'POST', pattern: /^\/api\/emails\/remove$/, handler: emailsRemove },
  { method: 'POST', pattern: /^\/api\/emails\/add$/, handler: emailsAdd },
  { method: 'POST', pattern: /^\/api\/emails\/delete$/, handler: emailsDelete },
  { method: 'POST', pattern: /^\/api\/emails\/forget$/, handler: emailsForget },
  { method: 'GET', pattern: /^\/api\/emails\/template$/, handler: emailsTemplate },
  { method: 'POST', pattern: /^\/api\/emails\/template$/, handler: emailsSaveTemplate },
  { method: 'GET', pattern: /^\/api\/whatsapp\/outreach$/, handler: whatsappView },
  { method: 'POST', pattern: /^\/api\/whatsapp\/write$/, handler: whatsappWrite },
  { method: 'POST', pattern: /^\/api\/whatsapp\/send$/, handler: whatsappSend },
  { method: 'POST', pattern: /^\/api\/whatsapp\/stop$/, handler: whatsappStop },
  { method: 'POST', pattern: /^\/api\/whatsapp\/test$/, handler: whatsappTest },
  { method: 'POST', pattern: /^\/api\/whatsapp\/draft$/, handler: whatsappDraft },
  { method: 'POST', pattern: /^\/api\/whatsapp\/remove$/, handler: whatsappRemove },
  { method: 'GET', pattern: /^\/api\/skipped$/, handler: skipped },
  { method: 'GET', pattern: /^\/api\/contacts$/, handler: contacts },
  { method: 'GET', pattern: /^\/api\/posts$/, handler: listPosts },
  { method: 'GET', pattern: /^\/api\/posts\/(?<id>[^/]+)$/, handler: postDetailRoute },
  { method: 'GET', pattern: /^\/api\/companies$/, handler: companies },
  { method: 'GET', pattern: /^\/api\/answers$/, handler: answers },
  { method: 'GET', pattern: /^\/api\/runs$/, handler: runs },
  { method: 'GET', pattern: /^\/api\/visibility$/, handler: visibility },
  { method: 'GET', pattern: /^\/api\/audit$/, handler: audit },
  { method: 'GET', pattern: /^\/api\/health$/, handler: health },
  { method: 'GET', pattern: /^\/api\/export\.csv$/, handler: exportCsv },
  { method: 'GET', pattern: /^\/api\/stats$/, handler: stats },
  { method: 'GET', pattern: /^\/screenshots\/(?<name>[^/]+)$/, handler: screenshot },
];
