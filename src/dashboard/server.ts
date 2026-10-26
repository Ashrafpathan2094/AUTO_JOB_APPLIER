import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { ProviderStateStore } from '../ai/provider-state';
import type { Logger } from '../core/logger';
import type { ApplicationStore } from '../storage/application-store';
import type { QaStore } from '../storage/qa-store';
import { readApplications, readQa } from './records';
import { isAllowedRequest, parseApplicationQuery } from './request-guard';
import { computeStats, filterApplications, runSummaries } from './stats';

export interface DashboardDeps {
  applications: Pick<ApplicationStore, 'readAll'>;
  qaStore: Pick<QaStore, 'readAll'>;
  providerState: Pick<ProviderStateStore, 'load'>;
  publicDir: string;
  logger?: Logger;
  // Undefined means the machine's local zone.
  timeZone?: string;
}

// Sent with the page only. Nothing from another origin loads and no inline script runs, even if page data were ever
// rendered as markup. The page's own script and stylesheet are same-origin, and app.js sets sizes through the CSSOM,
// which this policy allows.
const PAGE_HEADERS: OutgoingHttpHeaders = { 'content-security-policy': "default-src 'self'" };

// A Map, not an object literal: a plain object would answer a lookup such as "__proto__" with an inherited value.
const STATIC_FILES = new Map<string, { file: string; type: string; headers?: OutgoingHttpHeaders }>([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8', headers: PAGE_HEADERS }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8', headers: PAGE_HEADERS }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/style.css', { file: 'style.css', type: 'text/css; charset=utf-8' }],
]);

function sendJson(res: ServerResponse, status: number, body: unknown, headers: OutgoingHttpHeaders = {}): void {
  // Serialize before writing the head, so a body that cannot be encoded can still become a 500.
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(payload);
}

function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ENOENT';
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

  // HEAD takes the GET routes; Node sends no body for it.
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'method not allowed' }, { allow: 'GET, HEAD' });
    return;
  }

  const staticFile = STATIC_FILES.get(path);
  if (staticFile) {
    let body: Buffer;
    try {
      body = await readFile(join(deps.publicDir, staticFile.file));
    } catch (err) {
      if (!isNotFound(err)) throw err;
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    res.writeHead(200, { 'content-type': staticFile.type, 'cache-control': 'no-store', ...staticFile.headers });
    res.end(body);
    return;
  }

  if (path === '/api/applications') {
    const query = parseApplicationQuery(url.searchParams);
    if ('error' in query) {
      sendJson(res, 400, { error: query.error });
      return;
    }
    const records = await readApplications(deps.applications, deps.logger);
    sendJson(res, 200, filterApplications(records, query.filter, deps.timeZone));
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
    const records = await readQa(deps.qaStore, deps.logger);
    sendJson(res, 200, records.filter((r) => r.applicationId === id));
    return;
  }

  if (path === '/api/stats') {
    const [records, qa, state] = await Promise.all([
      readApplications(deps.applications, deps.logger),
      readQa(deps.qaStore, deps.logger),
      deps.providerState.load(),
    ]);
    sendJson(res, 200, computeStats(records, qa, state, deps.timeZone));
    return;
  }

  if (path === '/api/runs') {
    const records = await readApplications(deps.applications, deps.logger);
    sendJson(res, 200, runSummaries(records));
    return;
  }

  sendJson(res, 404, { error: 'not found' });
}

// Only the first line of an internal failure goes to the log. The client gets the generic body.
function firstLine(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.split(/\r?\n/, 1)[0];
}

export function createDashboardServer(deps: DashboardDeps): Server {
  return createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    // Checked before routing, so a rebinding page gets nothing from any route.
    if (!isAllowedRequest(req.headers, req.socket.localPort)) {
      sendJson(res, 421, { error: 'misdirected request' });
      return;
    }
    handle(deps, req, res).catch((err: unknown) => {
      deps.logger?.error(`dashboard: request failed: ${firstLine(err)}`);
      // A head already on the wire cannot carry a 500, so end the response that was started.
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, 500, { error: 'internal error' });
    });
  });
}
