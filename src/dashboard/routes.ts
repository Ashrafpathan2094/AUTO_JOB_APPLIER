import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { mergeAnnotations } from '../storage/annotation-store';
import {
  buildAnswers,
  buildCompanies,
  buildDataset,
  buildDetail,
  buildOverview,
  buildProviders,
  buildRuns,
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
import { parseApplicationsQuery, parseOverviewQuery } from './request-guard';
import type { DashboardDeps, Route, RouteContext } from './server';
import { computeStats } from './stats';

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
    readRunState(deps.dataDir),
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
  const { filter, sort, dir, page, pageSize } = query.value;
  const { dataset } = await loadDataset(deps);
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
    readRunState(deps.dataDir),
  ]);
  json(200, buildRuns(lines, records, runInProgressOf(lines, heartbeat, records, nowOf(deps))));
}

async function visibility({ deps, json }: RouteContext): Promise<void> {
  const performance = await readPerformance(deps.performance, deps.logger);
  json(200, buildVisibility(performance, deps.profileSkills()));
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
  const sources = (['ai', 'rule', 'cache', 'human'] as const).filter((source) => row.sources[source] > 0).map((source) => `${source} ${row.sources[source]}`);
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
  const { filter, sort, dir } = query.value;
  const { dataset } = await loadDataset(deps);
  const rows = sortRows(filterRows(dataset, filter), sort, dir);
  // A byte order mark at the front, so a spreadsheet reads the text as UTF-8.
  send(200, `﻿${toCsv(CSV_HEADER, rows.map(csvRow))}`, {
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

async function applicationQa({ deps, params, json }: RouteContext): Promise<void> {
  const records = await readQa(deps.qaStore, deps.logger);
  json(200, records.filter((record) => record.applicationId === params.id));
}

export const ROUTES: Route[] = [
  { method: 'GET', pattern: /^\/api\/overview$/, handler: overview },
  { method: 'GET', pattern: /^\/api\/applications$/, handler: listApplications },
  { method: 'GET', pattern: /^\/api\/applications\/(?<id>[^/]+)$/, handler: applicationDetail },
  { method: 'GET', pattern: /^\/api\/applications\/(?<id>[^/]+)\/qa$/, handler: applicationQa },
  { method: 'GET', pattern: /^\/api\/companies$/, handler: companies },
  { method: 'GET', pattern: /^\/api\/answers$/, handler: answers },
  { method: 'GET', pattern: /^\/api\/runs$/, handler: runs },
  { method: 'GET', pattern: /^\/api\/visibility$/, handler: visibility },
  { method: 'GET', pattern: /^\/api\/health$/, handler: health },
  { method: 'GET', pattern: /^\/api\/export\.csv$/, handler: exportCsv },
  { method: 'GET', pattern: /^\/api\/stats$/, handler: stats },
  { method: 'GET', pattern: /^\/screenshots\/(?<name>[^/]+)$/, handler: screenshot },
];
