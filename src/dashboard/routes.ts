import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { mergeAnnotations } from '../storage/annotation-store';
import {
  buildDataset,
  buildDetail,
  facetsOf,
  filterRows,
  screenshotNameOf,
  sortRows,
  type DashboardData,
  type Dataset,
} from './aggregate';
import { readAnnotations, readApplications, readQa, readRuns, readStatuses } from './records';
import { parseApplicationsQuery } from './request-guard';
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
  { method: 'GET', pattern: /^\/api\/applications$/, handler: listApplications },
  { method: 'GET', pattern: /^\/api\/applications\/(?<id>[^/]+)$/, handler: applicationDetail },
  { method: 'GET', pattern: /^\/api\/applications\/(?<id>[^/]+)\/qa$/, handler: applicationQa },
  { method: 'GET', pattern: /^\/api\/stats$/, handler: stats },
  { method: 'GET', pattern: /^\/screenshots\/(?<name>[^/]+)$/, handler: screenshot },
];
