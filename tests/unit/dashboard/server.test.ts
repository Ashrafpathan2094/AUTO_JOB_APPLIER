import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders, type OutgoingHttpHeaders, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Logger } from '../../../src/core/logger';
import type { ApplicationRecord, QaRecord } from '../../../src/core/types';
import { createDashboardServer, type DashboardDeps } from '../../../src/dashboard/server';

const record: ApplicationRecord = {
  id: 'naukri:1',
  runId: 'run-1',
  portal: 'naukri',
  job: { portal: 'naukri', id: '1', title: 'React Dev', company: 'Acme', url: 'https://x/1' },
  status: 'applied',
  questionsAsked: 1,
  dryRun: false,
  startedAt: '2026-10-25T10:00:00.000Z',
  finishedAt: '2026-10-25T10:00:05.000Z',
};
const qa: QaRecord = {
  applicationId: 'naukri:1',
  runId: 'run-1',
  question: { key: 'k', text: 'Notice?', type: 'text', required: true },
  answer: { text: '30 days', source: 'rule' },
  at: '2026-10-25T10:00:05.000Z',
};

let dir: string;
let base: string;
let server: ReturnType<typeof createDashboardServer>;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-dash-'));
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>Dashboard</title>', 'utf8');
  server = createDashboardServer({
    applications: { readAll: async () => [record] },
    qaStore: { readAll: async () => [qa] },
    providerState: { load: async () => ({ providers: {} }) },
    publicDir: dir,
    timeZone: 'UTC',
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

describe('dashboard server', () => {
  it('serves the page', async () => {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('Dashboard');
  });

  it('serves the real page assets', () =>
    withServer(createDashboardServer(storeDeps([record], [qa], { publicDir: join(process.cwd(), 'src', 'dashboard', 'public') })), async (url) => {
      expect((await fetch(`${url}/app.js`)).status).toBe(200);
      expect((await fetch(`${url}/style.css`)).status).toBe(200);
      expect(await (await fetch(`${url}/`)).text()).toContain('Applications per day');
    }));

  it('lists applications with filters', async () => {
    expect(await (await fetch(`${base}/api/applications`)).json()).toEqual([record]);
    expect(await (await fetch(`${base}/api/applications?status=failed`)).json()).toEqual([]);
    expect(await (await fetch(`${base}/api/applications?q=acme`)).json()).toEqual([record]);
  });

  it('returns qa for one application', async () => {
    expect(await (await fetch(`${base}/api/applications/${encodeURIComponent('naukri:1')}/qa`)).json()).toEqual([qa]);
    expect(await (await fetch(`${base}/api/applications/naukri:1/qa`)).json()).toEqual([qa]);
  });

  it('returns stats and runs', async () => {
    const stats = await (await fetch(`${base}/api/stats`)).json();
    expect(stats.totals).toEqual({ all: 1, applied: 1, skipped: 0, failed: 0 });
    expect(stats.bySource).toEqual({ rule: 1 });
    const runs = await (await fetch(`${base}/api/runs`)).json();
    expect(runs).toEqual([{ runId: 'run-1', startedAt: '2026-10-25T10:00:00.000Z', dryRun: false, applied: 1, skipped: 0, failed: 0 }]);
  });

  it('404s unknown routes and refuses path traversal', async () => {
    expect((await fetch(`${base}/api/nope`)).status).toBe(404);
    expect((await fetch(`${base}/../package.json`)).status).toBe(404);
    expect((await fetch(`${base}/missing.css`)).status).toBe(404);
  });
});

// Builds deps around the given store contents. Call only inside a test, after beforeAll has set `dir`.
function storeDeps(applications: unknown[], qaRecords: unknown[] = [qa], overrides: Partial<DashboardDeps> = {}): DashboardDeps {
  return {
    applications: { readAll: async () => applications as ApplicationRecord[] },
    qaStore: { readAll: async () => qaRecords as QaRecord[] },
    providerState: { load: async () => ({ providers: {} }) },
    publicDir: dir,
    timeZone: 'UTC',
    ...overrides,
  };
}

// Runs `run` against a listening copy of `local` and always closes it afterwards.
async function withServer(local: Server, run: (url: string) => Promise<void>): Promise<void> {
  await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${(local.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve) => local.close(() => resolve()));
  }
}

// Collects what the server logs. Each call is stored as the joined text of its arguments.
function recordingLogger(): { logger: Logger; warnings: string[]; errors: string[] } {
  const warnings: string[] = [];
  const errors: string[] = [];
  const logger: Logger = {
    level: 'debug',
    debug: () => undefined,
    info: () => undefined,
    warn: (...args) => {
      warnings.push(args.map(String).join(' '));
    },
    error: (...args) => {
      errors.push(args.map(String).join(' '));
    },
  };
  return { logger, warnings, errors };
}

// A copy of `value` without `key`, for building records that are missing one field.
function without(value: object, key: string): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...value };
  delete copy[key];
  return copy;
}

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

// Sends exactly the headers given. fetch sets Host itself and will not send a forged Origin, so the guard tests use this.
function rawRequest(port: number, options: { path?: string; headers?: OutgoingHttpHeaders } = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: options.path ?? '/', headers: options.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

// HTTP/1.0 does not require a Host header. Node's parser answers an HTTP/1.1 request without one with its own 400
// before the handler runs, so only this raw request reaches the guard with a missing Host.
function rawHttp10(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write('GET /api/runs HTTP/1.0\r\n\r\n'));
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('latin1')));
    socket.on('error', reject);
  });
}

function portOf(url: string): number {
  return Number(new URL(url).port);
}

describe('dashboard server input validation', () => {
  it('rejects an unknown status with 400', async () => {
    const res = await fetch(`${base}/api/applications?status=bogus`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid status' });
  });

  it('rejects malformed from and to dates with 400', async () => {
    const from = await fetch(`${base}/api/applications?from=2026-1-1`);
    expect(from.status).toBe(400);
    expect(await from.json()).toEqual({ error: 'invalid from' });

    const to = await fetch(`${base}/api/applications?to=2026/10/25`);
    expect(to.status).toBe(400);
    expect(await to.json()).toEqual({ error: 'invalid to' });
  });

  it('still accepts a known status and well-formed dates', async () => {
    expect(await (await fetch(`${base}/api/applications?status=applied`)).json()).toEqual([record]);
    expect(await (await fetch(`${base}/api/applications?status=applied&from=2026-10-25&to=2026-10-25`)).json()).toEqual([record]);
  });

  it('treats empty filter values as absent and trims q', async () => {
    expect(await (await fetch(`${base}/api/applications?status=&from=&to=&q=`)).json()).toEqual([record]);
    expect(await (await fetch(`${base}/api/applications?q=%20%20acme%20%20`)).json()).toEqual([record]);
  });

  it('caps q at 200 characters', () => {
    const longTitle = { ...record, id: 'naukri:9', job: { ...record.job, title: 'x'.repeat(200) } };
    return withServer(createDashboardServer(storeDeps([longTitle])), async (url) => {
      // 201 characters: only the first 200 can match the 200-character title.
      expect(await (await fetch(`${url}/api/applications?q=${'x'.repeat(201)}`)).json()).toEqual([longTitle]);
    });
  });

  it('returns 400 for a request target that does not parse', async () => {
    const res = await fetch(`${base}//`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid url' });
  });

  it('returns 400 for an application id that is not valid percent-encoding', async () => {
    const res = await fetch(`${base}/api/applications/%E0%A4%A/qa`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid application id' });
  });
});

describe('dashboard server skips malformed records', () => {
  // Without the guard, the record missing finishedAt is served as-is and computeStats throws on it.
  const missingFinishedAt: Partial<ApplicationRecord> = { ...record, id: 'naukri:2' };
  delete missingFinishedAt.finishedAt;
  const qaWithoutAnswer = { applicationId: 'naukri:1', runId: 'run-1', question: qa.question, at: qa.at };
  const qaWithStringQuestion = { ...qa, question: 'Notice?' };

  it('serves and counts only the valid records', () =>
    withServer(createDashboardServer(storeDeps([record, missingFinishedAt], [qa, qaWithoutAnswer, qaWithStringQuestion])), async (url) => {
      expect(await (await fetch(`${url}/api/applications`)).json()).toEqual([record]);

      const statsRes = await fetch(`${url}/api/stats`);
      expect(statsRes.status).toBe(200);
      const stats = await statsRes.json();
      expect(stats.totals.all).toBe(1);
      expect(stats.bySource).toEqual({ rule: 1 });

      expect(await (await fetch(`${url}/api/runs`)).json()).toEqual([
        { runId: 'run-1', startedAt: record.startedAt, dryRun: false, applied: 1, skipped: 0, failed: 0 },
      ]);
      expect(await (await fetch(`${url}/api/applications/naukri%3A1/qa`)).json()).toEqual([qa]);
    }));

  it('drops records with an unknown status, a non-string company, or a non-object entry', () =>
    withServer(
      createDashboardServer(
        storeDeps([record, { ...record, id: 'naukri:3', status: 'bogus' }, { ...record, id: 'naukri:4', job: { ...record.job, company: 42 } }, null, 'junk']),
      ),
      async (url) => {
        expect(await (await fetch(`${url}/api/applications`)).json()).toEqual([record]);
      },
    ));
});

describe('dashboard server warns about skipped records', () => {
  it('logs nothing when every record is valid', () => {
    const { logger, warnings } = recordingLogger();
    return withServer(createDashboardServer(storeDeps([record], [qa], { logger })), async (url) => {
      expect(await (await fetch(`${url}/api/applications`)).json()).toEqual([record]);
      expect(warnings).toEqual([]);
    });
  });

  it('logs one warning per read with the kind and count, and none of the record text', () => {
    const { logger, warnings } = recordingLogger();
    const leaky = { ...without(record, 'runId'), id: 'naukri:7', job: { ...record.job, title: 'LEAKY TITLE' } };
    const nullJob = { ...record, id: 'naukri:8', job: null };
    return withServer(createDashboardServer(storeDeps([record, leaky, nullJob], [qa], { logger })), async (url) => {
      expect(await (await fetch(`${url}/api/applications`)).json()).toEqual([record]);
      expect(warnings).toEqual(['dashboard: skipped 2 malformed application records']);
    });
  });

  it.each([
    ['runId is missing', { ...without(record, 'runId'), id: 'naukri:7' }],
    ['job.title is not a string', { ...record, id: 'naukri:8', job: { ...record.job, title: 42 } }],
    ['job is null', { ...record, id: 'naukri:9', job: null }],
    ['job.id is missing', { ...record, id: 'naukri:10', job: without(record.job, 'id') }],
    ['dryRun is not a boolean', { ...record, id: 'naukri:11', dryRun: 'no' }],
    ['reason is a number', { ...record, id: 'naukri:13', reason: 42 }],
    ['reason is null', { ...record, id: 'naukri:14', reason: null }],
    ['questionsAsked is a string', { ...record, id: 'naukri:15', questionsAsked: '1' }],
    ['questionsAsked is missing', { ...without(record, 'questionsAsked'), id: 'naukri:16' }],
  ])('skips a record where %s', (_label, malformed) => {
    const { logger, warnings } = recordingLogger();
    return withServer(createDashboardServer(storeDeps([record, malformed], [qa], { logger })), async (url) => {
      expect(await (await fetch(`${url}/api/applications`)).json()).toEqual([record]);
      expect(warnings).toEqual(['dashboard: skipped 1 malformed application record']);
    });
  });

  it.each(['finishedAt', 'startedAt'])('skips a record whose %s does not parse as a date', (field) => {
    const { logger, warnings } = recordingLogger();
    const malformed = { ...record, id: 'naukri:12', [field]: 'not a date' };
    return withServer(createDashboardServer(storeDeps([record, malformed], [qa], { logger })), async (url) => {
      expect(await (await fetch(`${url}/api/applications`)).json()).toEqual([record]);
      expect(warnings).toEqual(['dashboard: skipped 1 malformed application record']);
    });
  });

  it('keeps a record with a text reason, and a record that asked no questions', () => {
    const { logger, warnings } = recordingLogger();
    const noQuestions = { ...record, id: 'naukri:17', reason: 'Location', questionsAsked: 0 };
    return withServer(createDashboardServer(storeDeps([record, noQuestions], [qa], { logger })), async (url) => {
      expect(await (await fetch(`${url}/api/applications`)).json()).toEqual([record, noQuestions]);
      expect(warnings).toEqual([]);
    });
  });

  it('logs malformed Q&A records by kind and count, and skips them', () => {
    const { logger, warnings } = recordingLogger();
    const noApplicationId = without(qa, 'applicationId');
    const badSource = { ...qa, answer: { ...qa.answer, source: 7 } };
    return withServer(createDashboardServer(storeDeps([record], [qa, noApplicationId, badSource], { logger })), async (url) => {
      expect(await (await fetch(`${url}/api/applications/naukri%3A1/qa`)).json()).toEqual([qa]);
      expect(warnings).toEqual(['dashboard: skipped 2 malformed qa records']);
    });
  });
});

describe('dashboard server failures', () => {
  it('answers a store failure with a generic 500 and logs the detail', () => {
    const { logger, errors } = recordingLogger();
    const failing = storeDeps([], [qa], {
      applications: {
        readAll: async () => {
          throw new Error('disk unreadable at C:\\secret');
        },
      },
      logger,
    });
    return withServer(createDashboardServer(failing), async (url) => {
      const res = await fetch(`${url}/api/applications`);
      const body = await res.text();
      expect(res.status).toBe(500);
      expect(JSON.parse(body)).toEqual({ error: 'internal error' });
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(body).not.toContain('secret');
      expect(errors.join('\n')).toContain('disk unreadable at C:\\secret');
    });
  });

  it('serializes the body before writing the head, so an unencodable body becomes a 500', () => {
    const { logger, errors } = recordingLogger();
    const cyclic: Record<string, unknown> = { ...record, id: 'naukri:cyclic' };
    cyclic.self = cyclic;
    return withServer(createDashboardServer(storeDeps([cyclic], [qa], { logger })), async (url) => {
      const res = await fetch(`${url}/api/applications`, { signal: AbortSignal.timeout(3000) });
      expect(res.status).toBe(500);
      expect(JSON.parse(await res.text())).toEqual({ error: 'internal error' });
      expect(errors.join('\n')).toContain('circular');
    });
  });

  it('ends the response instead of writing a second head when a failure follows the head', () => {
    const { logger, errors } = recordingLogger();
    const local = createDashboardServer(
      storeDeps([], [qa], {
        applications: {
          readAll: async () => {
            throw new Error('late failure');
          },
        },
        logger,
      }),
    );
    // This listener runs after the server's own, so the head is out before the store call rejects.
    local.on('request', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.write('partial');
    });
    return withServer(local, async (url) => {
      const res = await fetch(`${url}/api/applications`, { signal: AbortSignal.timeout(3000) });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('partial');
      expect(errors.join('\n')).toContain('late failure');
    });
  });

  it('answers an unreadable static file with a logged generic 500', async () => {
    const publicDir = await mkdtemp(join(tmpdir(), 'jaa-dash-bad-'));
    try {
      // A directory where the stylesheet should be: reading it fails with EISDIR, which is not a missing file.
      await mkdir(join(publicDir, 'style.css'));
      const { logger, errors } = recordingLogger();
      await withServer(createDashboardServer(storeDeps([], [qa], { publicDir, logger })), async (url) => {
        const res = await fetch(`${url}/style.css`);
        expect(res.status).toBe(500);
        expect(JSON.parse(await res.text())).toEqual({ error: 'internal error' });
        expect(errors.join('\n')).toContain('EISDIR');
      });
    } finally {
      await rm(publicDir, { recursive: true, force: true });
    }
  });
});

describe('dashboard server methods', () => {
  it('answers HEAD like GET, without a body', async () => {
    const api = await fetch(`${base}/api/applications`, { method: 'HEAD' });
    expect(api.status).toBe(200);
    expect(api.headers.get('content-type')).toContain('application/json');
    expect(await api.text()).toBe('');
    const page = await fetch(`${base}/`, { method: 'HEAD' });
    expect(page.status).toBe(200);
    expect(await page.text()).toBe('');
  });

  it.each(['POST', 'DELETE'])('answers %s with 405 and an allow header', async (method) => {
    const res = await fetch(`${base}/api/stats`, { method });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
    expect(await res.json()).toEqual({ error: 'method not allowed' });
  });
});

describe('dashboard server responses and routing', () => {
  it('sends no-store on JSON and static responses', async () => {
    expect((await fetch(`${base}/api/runs`)).headers.get('cache-control')).toBe('no-store');
    expect((await fetch(`${base}/`)).headers.get('cache-control')).toBe('no-store');
  });

  it('shows a changed store on the next request, with no caching', async () => {
    const other = { ...record, id: 'naukri:5', job: { ...record.job, id: '5', title: 'Second Role' } };
    let current: ApplicationRecord[] = [record];
    const deps = storeDeps([], [qa], { applications: { readAll: async () => current } });
    await withServer(createDashboardServer(deps), async (url) => {
      expect(await (await fetch(`${url}/api/applications`)).json()).toEqual([record]);
      current = [other];
      expect(await (await fetch(`${url}/api/applications`)).json()).toEqual([other]);
    });
  });

  it('decodes an encoded slash in the application id for the qa route', () => {
    const slashQa = { ...qa, applicationId: 'naukri/1' };
    return withServer(createDashboardServer(storeDeps([record], [qa, slashQa])), async (url) => {
      expect(await (await fetch(`${url}/api/applications/naukri%2F1/qa`)).json()).toEqual([slashQa]);
    });
  });

  it('does not serve files beside the public directory, even when they exist', async () => {
    await writeFile(join(dir, 'secret.txt'), 'top secret', 'utf8');
    const port = portOf(base);
    const traversal = await rawRequest(port, { path: '/../package.json' });
    expect(traversal.status).toBe(404);
    const secret = await rawRequest(port, { path: '/secret.txt' });
    expect(secret.status).toBe(404);
    expect(secret.body).not.toContain('top secret');
  });

  it('treats __proto__ and constructor as unknown routes', async () => {
    expect((await fetch(`${base}/__proto__`)).status).toBe(404);
    expect((await fetch(`${base}/constructor`)).status).toBe(404);
  });
});

describe('dashboard server host and origin guard', () => {
  it('answers a Host that does not name this server with 421, before routing', async () => {
    const port = portOf(base);
    const res = await rawRequest(port, { path: '/api/applications', headers: { host: `evil.example:${port}` } });
    expect(res.status).toBe(421);
    expect(JSON.parse(res.body)).toEqual({ error: 'misdirected request' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('answers a request with no Host header with 421', async () => {
    const reply = await rawHttp10(portOf(base));
    expect(reply).toMatch(/^HTTP\/1\.[01] 421 /);
  });

  it('answers a correct Host with a foreign Origin with 421', async () => {
    const port = portOf(base);
    const foreign = await rawRequest(port, { headers: { host: `127.0.0.1:${port}`, origin: 'http://evil.example' } });
    expect(foreign.status).toBe(421);
    expect(JSON.parse(foreign.body)).toEqual({ error: 'misdirected request' });
    const secure = await rawRequest(port, { headers: { host: `127.0.0.1:${port}`, origin: `https://127.0.0.1:${port}` } });
    expect(secure.status).toBe(421);
  });

  it('accepts loopback hosts in any letter case, and a loopback Origin', async () => {
    const port = portOf(base);
    const upper = await rawRequest(port, { path: '/api/runs', headers: { host: `LOCALHOST:${port}` } });
    expect(upper.status).toBe(200);
    const origin = await rawRequest(port, { path: '/api/runs', headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` } });
    expect(origin.status).toBe(200);
    const ipv6 = await rawRequest(port, { path: '/api/runs', headers: { host: `[::1]:${port}` } });
    expect(ipv6.status).toBe(200);
  });
});

describe('dashboard server time zone', () => {
  // 02:00 UTC on the 25th is still the 24th in New York, which is UTC-4 that week.
  const early = { ...record, id: 'naukri:8', startedAt: '2026-10-25T01:55:00.000Z', finishedAt: '2026-10-25T02:00:00.000Z' };

  it('buckets days and applies date filters in the configured zone', () =>
    withServer(createDashboardServer(storeDeps([early], [qa], { timeZone: 'America/New_York' })), async (url) => {
      const stats = await (await fetch(`${url}/api/stats`)).json();
      expect(stats.byDay).toEqual([{ day: '2026-10-24', applied: 1, skipped: 0, failed: 0 }]);
      expect(await (await fetch(`${url}/api/applications?from=2026-10-25`)).json()).toEqual([]);
      expect(await (await fetch(`${url}/api/applications?to=2026-10-24`)).json()).toEqual([early]);
    }));

  it('buckets days by UTC when the configured zone is UTC', () =>
    withServer(createDashboardServer(storeDeps([early])), async (url) => {
      expect(await (await fetch(`${url}/api/applications?from=2026-10-25`)).json()).toEqual([early]);
      expect(await (await fetch(`${url}/api/applications?to=2026-10-24`)).json()).toEqual([]);
    }));
});

describe('dashboard server headers and errors', () => {
  it('sets nosniff on every response', async () => {
    const requests: Array<[string, RequestInit]> = [
      [`${base}/`, {}],
      [`${base}/api/applications?status=bogus`, {}],
      [`${base}/api/nope`, {}],
      [`${base}//`, {}],
      [`${base}/`, { method: 'POST' }],
    ];
    for (const [url, init] of requests) {
      const res = await fetch(url, init);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      await res.text();
    }
  });

  it.each(['/', '/index.html'])('sends a content security policy with the page at %s', async (path) => {
    const res = await fetch(`${base}${path}`);
    expect(res.headers.get('content-security-policy')).toBe("default-src 'self'");
    await res.text();
  });
});
