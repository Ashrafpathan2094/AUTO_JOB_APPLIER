import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { annotationKey, mergeAnnotations } from '../storage/annotation-store';
import {
  annotationView,
  buildAnswers,
  buildCompanies,
  buildDataset,
  buildDetail,
  buildOverview,
  buildProviders,
  buildRuns,
  buildSkipped,
  buildVisibility,
  facetsOf,
  filterRows,
  lastSyncOf,
  resolveRange,
  runInProgressOf,
  screenshotNameOf,
  sortRows,
  type DashboardData,
  type Dataset,
  type Row,
  type RowFilter,
} from './aggregate';
import { toCsv, type CsvCell } from './csv';
import {
  readAnnotations,
  readApplications,
  readDataFiles,
  readPerformance,
  readQa,
  readRuns,
  readRunState,
  readStatuses,
} from './records';
import { parseApplicationsQuery, parseOverviewQuery, parseSkippedQuery, resolveNames, type ApplicationsQuery } from './request-guard';
import type { DashboardDeps, Route, RouteContext } from './server';
import { computeStats } from './stats';
import { MAX_FLAGGED_ANSWERS, parseAnnotationBody, parseFlagBody, readWriteBody } from './write-guard';

const MAX_ID_LENGTH = 200;

const isMissing = (err: unknown): boolean => {
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  return code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR';
};

const nowOf = (deps: DashboardDeps): Date => deps.now?.() ?? new Date();

/** Reads what the application rows are made from and makes the dataset. Every request reads the files afresh. */
async function loadDataset(deps: DashboardDeps): Promise<{ dataset: Dataset; data: DashboardData }> {
  const [records, qa, snapshots, annotationLines] = await Promise.all([
    readApplications(deps.applications, deps.logger),
    readQa(deps.qaStore, deps.logger),
    readStatuses(deps.statuses, deps.logger),
    readAnnotations(deps.annotations, deps.logger),
  ]);
  const data: DashboardData = { records, qa, snapshots, annotations: mergeAnnotations(annotationLines) };
  return { dataset: buildDataset(data, { now: nowOf(deps), timeZone: deps.timeZone }), data };
}

/** The query's filter, with the companies and Naukri statuses it asks for read against the names the rows have. */
function filterOf(query: ApplicationsQuery, dataset: Dataset): RowFilter {
  const companies = new Set(dataset.rows.map((row) => row.company.trim().toLowerCase()));
  const statuses = new Set(dataset.rows.flatMap((row) => (row.naukri?.status ? [row.naukri.status.trim().toLowerCase()] : [])));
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
  const [{ dataset, data }, runs, performance, providers, heartbeat] = await Promise.all([
    loadDataset(deps),
    readRuns(deps.runs, deps.logger),
    readPerformance(deps.performance, deps.logger),
    deps.providerState.load(),
    readRunState(deps.dataDir, 'naukri'),
  ]);
  const range = resolveRange(dataset, query.value.from, query.value.to);
  if ('error' in range) {
    json(400, { error: range.error });
    return;
  }
  json(200, buildOverview(dataset, { range, runs, providers, heartbeat, lastSync: lastSyncOf(data.snapshots, performance) }));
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
    facets: facetsOf(filterRows(dataset, { kinds: filter.kinds })),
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
  json(200, detail);
}

async function skipped({ deps, url, json }: RouteContext): Promise<void> {
  const query = parseSkippedQuery(url.searchParams);
  if ('error' in query) {
    json(400, { error: query.error });
    return;
  }
  const { dataset } = await loadDataset(deps);
  json(200, buildSkipped(dataset, query.value));
}

async function companies({ deps, json }: RouteContext): Promise<void> {
  const { dataset } = await loadDataset(deps);
  json(200, buildCompanies(dataset, deps.settings.maxApplicationsPerCompany));
}

async function answers({ deps, json }: RouteContext): Promise<void> {
  const { dataset } = await loadDataset(deps);
  json(200, buildAnswers(dataset));
}

async function runs({ deps, json }: RouteContext): Promise<void> {
  const [records, lines, heartbeat] = await Promise.all([
    readApplications(deps.applications, deps.logger),
    readRuns(deps.runs, deps.logger),
    readRunState(deps.dataDir, 'naukri'),
  ]);
  json(200, buildRuns(lines, records, runInProgressOf(lines, heartbeat, records, nowOf(deps))));
}

async function visibility({ deps, json }: RouteContext): Promise<void> {
  const performance = await readPerformance(deps.performance, deps.logger);
  json(200, buildVisibility(performance, deps.profile()));
}

async function health({ deps, json }: RouteContext): Promise<void> {
  const [snapshots, performance, state, files] = await Promise.all([
    readStatuses(deps.statuses, deps.logger),
    readPerformance(deps.performance, deps.logger),
    deps.providerState.load(),
    readDataFiles(deps.dataDir),
  ]);
  const { providers, ...settings } = deps.settings;
  json(200, {
    providers: buildProviders(state, providers),
    lastSync: lastSyncOf(snapshots, performance),
    files,
    // The names only: no key, no login, and nothing of the profile is ever in the settings.
    config: { ...settings, providers: providers.map(({ name }) => name) },
    dataDir: deps.dataDir,
    version: deps.version,
  });
}

/** The mark at the front of a text file that tells a spreadsheet the text is UTF-8. Written as a code point, not as the character. */
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

const CSV_HEADER = [
  'id',
  'title',
  'company',
  'location',
  'url',
  'applied_at',
  'kind',
  'stage',
  'naukri_status',
  'naukri_status_at',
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
] as const;

function csvRow(row: Row): CsvCell[] {
  const sources = (['ai', 'rule', 'cache', 'human', 'guess'] as const).filter((source) => row.sources[source] > 0).map((source) => `${source} ${row.sources[source]}`);
  return [
    row.id,
    row.title,
    row.company,
    row.location,
    row.url,
    row.appliedAt,
    row.kind,
    row.stage,
    row.naukri?.status,
    row.naukri?.statusAt,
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
  const { dataset } = await loadDataset(deps);
  const rows = sortRows(filterRows(dataset, filterOf(query.value, dataset)), sort, dir);
  // A byte order mark at the front, so a spreadsheet reads the text as UTF-8.
  send(200, `${BYTE_ORDER_MARK}${toCsv(CSV_HEADER, rows.map(csvRow))}`, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="applications.csv"',
  });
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
    const { portal, jobId } = entry.row;
    const at = nowOf(deps).toISOString();
    const { appliedByHand, ...fields } = patch.value;
    const handApplied = appliedByHand === undefined ? {} : { appliedByHandAt: appliedByHand ? at : null };
    await deps.annotations.append({ portal, jobId, at, ...fields, ...handApplied });
    const merged = mergeAnnotations(await readAnnotations(deps.annotations, deps.logger)).get(annotationKey(portal, jobId));
    json(200, annotationView(merged));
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

/** Starts the Naukri sync in this process. Not while a run is going: both would use the one saved browser profile. */
async function startSync({ deps, req, json }: RouteContext): Promise<void> {
  const body = await readWriteBody(req, { allowEmpty: true });
  if (!body.ok) return refuse(json, body.status, body.error);
  const empty = body.value === undefined || (typeof body.value === 'object' && body.value !== null && !Array.isArray(body.value) && Object.keys(body.value).length === 0);
  if (!empty) return refuse(json, 400, 'the body must be empty');
  const [lines, heartbeat] = await Promise.all([readRuns(deps.runs, deps.logger), readRunState(deps.dataDir, 'naukri')]);
  if (runInProgressOf(lines, heartbeat, [], nowOf(deps)) !== null) {
    json(409, { running: true, runInProgress: true });
    return;
  }
  if (!deps.sync.start()) {
    json(409, { running: true });
    return;
  }
  json(202, { started: true });
}

function syncStatus({ deps, json }: RouteContext): void {
  json(200, deps.sync.status());
}

/**
 * The routes. The shapes of the answers are the interfaces in aggregate.ts (Overview, Row, Detail, CompanyRow, AnswerGroup,
 * RunRow, Visibility, ProviderRow) and sync-runner.ts (SyncStatus). What a request may carry:
 *
 * - `GET /api/overview?from&to`: days as YYYY-MM-DD; `to` is today and `from` the first day with data unless given.
 * - `GET /api/applications` and `GET /api/export.csv`: `search`, `kind` (application, unknown, naukri_only, failed, skipped;
 *   several with commas; the real applications when left out), `stage`, `status` (Naukri's newest status text), `company`,
 *   `run`, `source` (ai, rule, cache, human), `from`, `to`, `matchMin` (0 to 100), `questions` (yes or no), `starred` (yes or
 *   no), `followUp=due`, `sort` (appliedAt, title, company, location, stage, match, questions, followUp, statusAt), `dir`,
 *   `page`, `pageSize` (50, at most 200). A list filter takes a value more than once or several split by commas; a company or
 *   status the data has counts as one name even when it holds a comma ("Acme, Inc."). The export ignores `page` and `pageSize`.
 * - `GET /api/applications/:id`: the id as in a row, for example `naukri:123456`.
 * - `GET /api/skipped`: the jobs the tool skipped (dry runs left out). `state` (pending, the default, or applied), `reason`
 *   (reason keys such as external_apply or company_cap, several with commas), `search`, `from`, `to` (the day of the skip),
 *   `sort` (skippedAt, title, company, postedAt), `dir`, `page`, `pageSize` (50, at most 200).
 * - `POST /api/applications/:id/annotation`, `POST /api/qa/flag`, `POST /api/sync`: they need the `X-Requested-With:
 *   job-auto-applier` header and a JSON body of at most 16 KB (see write-guard.ts). A sync is refused with 409 when one is
 *   running (`{ running: true }`) or when a run is in progress (`{ running: true, runInProgress: true }`).
 */
export const ROUTES: Route[] = [
  { method: 'GET', pattern: /^\/api\/overview$/, handler: overview },
  { method: 'GET', pattern: /^\/api\/applications$/, handler: listApplications },
  { method: 'GET', pattern: /^\/api\/applications\/(?<id>[^/]+)$/, handler: applicationDetail },
  { method: 'POST', pattern: /^\/api\/applications\/(?<id>[^/]+)\/annotation$/, handler: annotate },
  { method: 'POST', pattern: /^\/api\/qa\/flag$/, handler: flagAnswer },
  { method: 'POST', pattern: /^\/api\/sync$/, handler: startSync },
  { method: 'GET', pattern: /^\/api\/sync\/status$/, handler: syncStatus },
  { method: 'GET', pattern: /^\/api\/skipped$/, handler: skipped },
  { method: 'GET', pattern: /^\/api\/companies$/, handler: companies },
  { method: 'GET', pattern: /^\/api\/answers$/, handler: answers },
  { method: 'GET', pattern: /^\/api\/runs$/, handler: runs },
  { method: 'GET', pattern: /^\/api\/visibility$/, handler: visibility },
  { method: 'GET', pattern: /^\/api\/health$/, handler: health },
  { method: 'GET', pattern: /^\/api\/export\.csv$/, handler: exportCsv },
  { method: 'GET', pattern: /^\/api\/stats$/, handler: stats },
  { method: 'GET', pattern: /^\/screenshots\/(?<name>[^/]+)$/, handler: screenshot },
];
