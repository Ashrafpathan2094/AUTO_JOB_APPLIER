import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { ProviderStateStore } from '../ai/provider-state';
import type { ApplicationStore } from '../storage/application-store';
import type { QaStore } from '../storage/qa-store';
import { readApplications, readQa } from './records';
import { parseApplicationQuery } from './request-guard';
import { computeStats, filterApplications, runSummaries } from './stats';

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

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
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
