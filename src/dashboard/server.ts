import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { ProviderStateStore } from '../ai/provider-state';
import type { ApplicationRecord, QaRecord } from '../core/types';
import type { ApplicationStore } from '../storage/application-store';
import type { QaStore } from '../storage/qa-store';
import { computeStats, filterApplications, runSummaries, type ApplicationFilter } from './stats';

export interface DashboardDeps {
  applications: Pick<ApplicationStore, 'readAll'>;
  qaStore: Pick<QaStore, 'readAll'>;
  providerState: Pick<ProviderStateStore, 'load'>;
  publicDir: string;
}

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
};

const APPLICATION_STATUSES: ReadonlySet<string> = new Set(['applied', 'skipped', 'failed']);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_QUERY_LENGTH = 200;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Drop malformed records before computing anything: filterApplications, computeStats, and runSummaries
// assume these shapes, and a bad record can throw or skew the counts.
function isApplicationRecord(value: unknown): value is ApplicationRecord {
  return (
    isObject(value) &&
    typeof value.status === 'string' &&
    APPLICATION_STATUSES.has(value.status) &&
    typeof value.startedAt === 'string' &&
    typeof value.finishedAt === 'string' &&
    isObject(value.job) &&
    typeof value.job.title === 'string' &&
    typeof value.job.company === 'string'
  );
}

function isQaRecord(value: unknown): value is QaRecord {
  return isObject(value) && isObject(value.question) && isObject(value.answer);
}

async function readApplications(store: Pick<ApplicationStore, 'readAll'>): Promise<ApplicationRecord[]> {
  return (await store.readAll()).filter(isApplicationRecord);
}

async function readQa(store: Pick<QaStore, 'readAll'>): Promise<QaRecord[]> {
  return (await store.readAll()).filter(isQaRecord);
}

type ApplicationQuery = { filter: ApplicationFilter } | { error: string };

// Empty values count as absent, matching how filterApplications treats them.
function parseApplicationQuery(params: URLSearchParams): ApplicationQuery {
  const status = params.get('status') ?? '';
  if (status && !APPLICATION_STATUSES.has(status)) return { error: 'invalid status' };
  const from = params.get('from') ?? '';
  if (from && !DATE_PATTERN.test(from)) return { error: 'invalid from' };
  const to = params.get('to') ?? '';
  if (to && !DATE_PATTERN.test(to)) return { error: 'invalid to' };
  const q = Array.from((params.get('q') ?? '').trim()).slice(0, MAX_QUERY_LENGTH).join('');
  return { filter: { status: status || undefined, from: from || undefined, to: to || undefined, q } };
}

async function handle(deps: DashboardDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://localhost');
  } catch {
    sendJson(res, 400, { error: 'invalid url' });
    return;
  }
  const path = url.pathname;

  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'method not allowed' });
    return;
  }

  const staticFile = STATIC_FILES[path];
  if (staticFile) {
    try {
      const body = await readFile(join(deps.publicDir, staticFile.file));
      res.writeHead(200, { 'content-type': staticFile.type, 'cache-control': 'no-store' });
      res.end(body);
    } catch {
      sendJson(res, 404, { error: 'not found' });
    }
    return;
  }

  if (path === '/api/applications') {
    const query = parseApplicationQuery(url.searchParams);
    if ('error' in query) {
      sendJson(res, 400, { error: query.error });
      return;
    }
    sendJson(res, 200, filterApplications(await readApplications(deps.applications), query.filter));
    return;
  }

  const qaMatch = path.match(/^\/api\/applications\/(.+)\/qa$/);
  if (qaMatch) {
    let id: string;
    try {
      id = decodeURIComponent(qaMatch[1]);
    } catch {
      sendJson(res, 400, { error: 'invalid application id' });
      return;
    }
    const records = await readQa(deps.qaStore);
    sendJson(res, 200, records.filter((r) => r.applicationId === id));
    return;
  }

  if (path === '/api/stats') {
    const [records, qa, state] = await Promise.all([
      readApplications(deps.applications),
      readQa(deps.qaStore),
      deps.providerState.load(),
    ]);
    sendJson(res, 200, computeStats(records, qa, state));
    return;
  }

  if (path === '/api/runs') {
    sendJson(res, 200, runSummaries(await readApplications(deps.applications)));
    return;
  }

  sendJson(res, 404, { error: 'not found' });
}

export function createDashboardServer(deps: DashboardDeps): Server {
  return createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    handle(deps, req, res).catch((err: unknown) => {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
  });
}
