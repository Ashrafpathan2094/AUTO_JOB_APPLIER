import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
function storeDeps(applications: unknown[], qaRecords: unknown[] = [qa]): DashboardDeps {
  return {
    applications: { readAll: async () => applications as ApplicationRecord[] },
    qaStore: { readAll: async () => qaRecords as QaRecord[] },
    providerState: { load: async () => ({ providers: {} }) },
    publicDir: dir,
  };
}

async function withServer(deps: DashboardDeps, run: (url: string) => Promise<void>): Promise<void> {
  const local = createDashboardServer(deps);
  await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${(local.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve) => local.close(() => resolve()));
  }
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
    return withServer(storeDeps([longTitle]), async (url) => {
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
    withServer(storeDeps([record, missingFinishedAt], [qa, qaWithoutAnswer, qaWithStringQuestion]), async (url) => {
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
      storeDeps([record, { ...record, id: 'naukri:3', status: 'bogus' }, { ...record, id: 'naukri:4', job: { ...record.job, company: 42 } }, null, 'junk']),
      async (url) => {
        expect(await (await fetch(`${url}/api/applications`)).json()).toEqual([record]);
      },
    ));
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

  it('returns a JSON 500 when a store throws', () =>
    withServer(
      { ...storeDeps([]), applications: { readAll: async () => { throw new Error('store offline'); } } },
      async (url) => {
        const res = await fetch(`${url}/api/applications`);
        expect(res.status).toBe(500);
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(await res.json()).toHaveProperty('error');
      },
    ));
});
