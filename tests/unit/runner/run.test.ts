import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CacheAnswerer } from '../../../src/answering/cache-answerer';
import { parseConfig } from '../../../src/config/env';
import { createLogger } from '../../../src/core/logger';
import type { ApplicationRecord, JobRef, QaRecord, Question, QuestionAnswerer, SearchFilters } from '../../../src/core/types';
import { AccessDeniedError } from '../../../src/portals/naukri/page-state';
import { FatalPortalError, type ApplyOutcome, type Portal } from '../../../src/portals/portal';
import { exclusionReason, makeRunId, runApply, type RunDeps } from '../../../src/runner/run';
import { ApplicationStore } from '../../../src/storage/application-store';

const silent = createLogger('error', { debug() {}, info() {}, warn() {}, error() {} });
const answer: QuestionAnswerer = async () => ({ kind: 'unanswered' });

function job(id: string, title = 'Developer', company = 'Co'): JobRef {
  return { portal: 'naukri', id, title, company, url: `https://example.com/${id}` };
}

class FakePortal implements Portal {
  readonly id = 'naukri' as const;
  applied: string[] = [];
  closed = false;
  loggedIn = false;
  constructor(
    private readonly jobs: JobRef[],
    private readonly outcomes: Record<string, ApplyOutcome | Error> = {},
    private readonly searchError?: Error,
    private readonly loginError?: Error,
  ) {}
  async ensureLoggedIn() {
    if (this.loginError) throw this.loginError;
    this.loggedIn = true;
  }
  async *search(_filters: SearchFilters) {
    if (this.searchError) throw this.searchError;
    for (const j of this.jobs) yield j;
  }
  async apply(j: JobRef): Promise<ApplyOutcome> {
    this.applied.push(j.id);
    const outcome = this.outcomes[j.id];
    if (outcome instanceof Error) throw outcome;
    return outcome ?? { status: 'applied', qa: [] };
  }
  async close() {
    this.closed = true;
  }
}

function config(overrides: Record<string, string> = {}) {
  return parseConfig({
    NAUKRI_KEYWORDS: 'dev',
    AI_PROVIDERS: 'groq',
    AI_GROQ_API_KEY: 'k',
    AI_GROQ_MODEL: 'm',
    MIN_DELAY_MS: '0',
    MAX_DELAY_MS: '0',
    ...overrides,
  });
}

function stores(appliedBefore: string[] = []) {
  const applications: ApplicationRecord[] = [];
  const qa: QaRecord[] = [];
  return {
    applications,
    qa,
    applicationStore: {
      append: async (r: ApplicationRecord) => {
        applications.push(r);
      },
      appliedIds: async () => new Set(appliedBefore),
    },
    qaStore: {
      append: async (r: QaRecord) => {
        qa.push(r);
      },
    },
  };
}

function deps(portal: FakePortal, cfg = config(), s = stores(), extra: Partial<RunDeps> = {}): RunDeps {
  return {
    config: cfg,
    portal,
    answer,
    applications: s.applicationStore,
    qaStore: s.qaStore,
    log: silent,
    sleep: async () => {},
    now: () => new Date('2026-10-25T10:00:00Z'),
    ...extra,
  };
}

/** A logger that keeps the warnings and errors it is given, so a test can check them. */
function captureLog() {
  const warnings: string[] = [];
  const errors: string[] = [];
  const keep = (into: string[]) => (...args: unknown[]) => void into.push(args.map(String).join(' '));
  return { log: createLogger('debug', { debug() {}, info() {}, warn: keep(warnings), error: keep(errors) }), warnings, errors };
}

/** Records every inter-job wait, and how many apply calls had been made when each wait started. */
function recordWaits(portal: FakePortal) {
  const waits: number[] = [];
  const appliesBeforeWait: number[] = [];
  const sleep = async (ms: number) => {
    waits.push(ms);
    appliesBeforeWait.push(portal.applied.length);
  };
  return { waits, appliesBeforeWait, sleep };
}

describe('makeRunId', () => {
  it('formats local date and time', () => {
    expect(makeRunId(new Date(2026, 9, 25, 9, 5, 7))).toBe('20261025-090507');
  });
});

describe('exclusionReason', () => {
  it('matches title keywords and company names case-insensitively', () => {
    expect(exclusionReason(job('1', 'Senior React Dev'), ['senior'], [])).toBe('excluded_title:senior');
    expect(exclusionReason(job('1', 'Dev', 'Bad Corp Ltd'), [], ['bad corp'])).toBe('excluded_company:bad corp');
    expect(exclusionReason(job('1'), ['senior'], ['bad corp'])).toBeUndefined();
  });
});

describe('runApply', () => {
  it('logs in, applies up to the cap, records outcomes, and closes the portal', async () => {
    const portal = new FakePortal([job('1'), job('2'), job('3')]);
    const s = stores();
    const summary = await runApply(deps(portal, config({ MAX_APPLICATIONS_PER_RUN: '2' }), s));
    expect(portal.loggedIn).toBe(true);
    expect(portal.applied).toEqual(['1', '2']);
    expect(summary).toMatchObject({ applied: 2, skipped: 0, failed: 0, stoppedBecause: 'cap reached' });
    expect(s.applications.map((r) => [r.id, r.status, r.runId])).toEqual([
      ['naukri:1', 'applied', summary.runId],
      ['naukri:2', 'applied', summary.runId],
    ]);
    expect(portal.closed).toBe(true);
  });

  it('skips ids applied in earlier runs without calling apply or writing a record', async () => {
    const portal = new FakePortal([job('old'), job('new')]);
    const s = stores(['old']);
    await runApply(deps(portal, config(), s));
    expect(portal.applied).toEqual(['new']);
    expect(s.applications.map((r) => r.id)).toEqual(['naukri:new']);
  });

  it('writes a skipped record for exclusions without calling apply', async () => {
    const portal = new FakePortal([job('1', 'Senior Dev'), job('2')]);
    const s = stores();
    const summary = await runApply(deps(portal, config({ NAUKRI_EXCLUDE_TITLE_KEYWORDS: 'senior' }), s));
    expect(portal.applied).toEqual(['2']);
    expect(s.applications[0]).toMatchObject({ id: 'naukri:1', status: 'skipped', reason: 'excluded_title:senior' });
    expect(summary).toMatchObject({ applied: 1, skipped: 1 });
  });

  it('turns a thrown error into a failed record and continues', async () => {
    const portal = new FakePortal([job('1'), job('2')], { '1': new Error('boom') });
    const s = stores();
    const summary = await runApply(deps(portal, config(), s));
    expect(s.applications[0]).toMatchObject({ status: 'failed', reason: 'unexpected error: boom' });
    expect(summary).toMatchObject({ applied: 1, failed: 1 });
  });

  it('records only the first line of a thrown error message, without terminal controls', async () => {
    const message = '\u001b[31mlocator.fill: Timeout 30000ms exceeded.\u001b[0m\nCall log:\n  - fill("secret-answer-42")';
    const portal = new FakePortal([job('1')], { '1': new Error(message) });
    const s = stores();
    await runApply(deps(portal, config(), s));
    const reason = s.applications[0]?.reason ?? '';
    expect(reason).toMatch(/^unexpected error: .*Timeout 30000ms exceeded/);
    expect(reason).not.toContain('secret-answer-42');
    expect(reason).not.toContain('\n');
    expect(reason).not.toContain('\u001b');
  });

  it('aborts after the consecutive failure limit and names the last failing reason', async () => {
    const failed: ApplyOutcome = { status: 'failed', reason: 'no_outcome', qa: [] };
    const portal = new FakePortal([job('1'), job('2'), job('3')], { '1': failed, '2': failed, '3': failed });
    const summary = await runApply(deps(portal, config({ MAX_CONSECUTIVE_FAILURES: '2' })));
    expect(portal.applied).toEqual(['1', '2']);
    expect(summary.stoppedBecause).toBe('2 consecutive failures (last: no_outcome), naukri selectors may have changed');
  });

  it('names the last reason, not the first, when the failures differ', async () => {
    const portal = new FakePortal([job('1'), job('2')], {
      '1': { status: 'failed', reason: 'no_outcome', qa: [] },
      '2': { status: 'failed', reason: 'unanswered_question', qa: [] },
    });
    const summary = await runApply(deps(portal, config({ MAX_CONSECUTIVE_FAILURES: '2' })));
    expect(summary.stoppedBecause).toBe('2 consecutive failures (last: unanswered_question), naukri selectors may have changed');
  });

  it('says so when the last failure came without a reason', async () => {
    const portal = new FakePortal([job('1')], { '1': { status: 'failed', qa: [] } });
    const summary = await runApply(deps(portal, config({ MAX_CONSECUTIVE_FAILURES: '1' })));
    expect(summary.stoppedBecause).toBe('1 consecutive failures (last: no reason given), naukri selectors may have changed');
  });

  it('keeps the last reason on one line, without terminal controls or a call log', async () => {
    const portal = new FakePortal([job('1')], {
      '1': { status: 'failed', reason: 'error: boom\u001b[31m\nCall log:\n  - fill("secret-answer-42")', qa: [] },
    });
    const summary = await runApply(deps(portal, config({ MAX_CONSECUTIVE_FAILURES: '1' })));
    expect(summary.stoppedBecause).toBe('1 consecutive failures (last: error: boom), naukri selectors may have changed');
    expect(summary.stoppedBecause).not.toContain('secret-answer-42');
  });

  it('resets the failure counter after a success', async () => {
    const failed: ApplyOutcome = { status: 'failed', reason: 'no_outcome', qa: [] };
    const portal = new FakePortal([job('1'), job('2'), job('3'), job('4')], { '1': failed, '3': failed });
    const summary = await runApply(deps(portal, config({ MAX_CONSECUTIVE_FAILURES: '2' })));
    expect(summary.stoppedBecause).toBeUndefined();
    expect(summary).toMatchObject({ applied: 2, failed: 2 });
  });

  it('stops when the portal requests a stop', async () => {
    const portal = new FakePortal([job('1'), job('2')], {
      '1': { status: 'skipped', reason: 'stopped_by_user', qa: [], stopRequested: true },
    });
    const summary = await runApply(deps(portal, config()));
    expect(portal.applied).toEqual(['1']);
    expect(summary.stoppedBecause).toBe('stopped by user');
  });

  it('stops when shouldStop reports an interrupt, without waiting first', async () => {
    const portal = new FakePortal([job('1'), job('2')]);
    const rec = recordWaits(portal);
    const summary = await runApply(deps(portal, config(), stores(), { sleep: rec.sleep, shouldStop: () => portal.applied.length > 0 }));
    expect(portal.applied).toEqual(['1']);
    expect(summary.stoppedBecause).toBe('interrupted');
    expect(rec.waits).toEqual([]);
  });

  it('writes qa records with the application id and run id', async () => {
    const question = { key: 'k', text: 'Q?', type: 'text' as const, required: true };
    const portal = new FakePortal([job('1')], {
      '1': { status: 'applied', qa: [{ question, answer: { text: 'A', source: 'rule' } }] },
    });
    const s = stores();
    const summary = await runApply(deps(portal, config(), s));
    expect(s.qa).toEqual([{ applicationId: 'naukri:1', runId: summary.runId, question, answer: { text: 'A', source: 'rule' }, at: '2026-10-25T10:00:00.000Z' }]);
    expect(s.applications[0].questionsAsked).toBe(1);
  });

  it('counts dry-run skips toward the cap and marks records as dry run', async () => {
    const dry: ApplyOutcome = { status: 'skipped', reason: 'dry_run', qa: [] };
    const portal = new FakePortal([job('1'), job('2')], { '1': dry, '2': dry });
    const s = stores();
    const summary = await runApply(deps(portal, config({ DRY_RUN: 'true', MAX_APPLICATIONS_PER_RUN: '1' }), s));
    expect(portal.applied).toEqual(['1']);
    expect(summary.stoppedBecause).toBe('cap reached');
    expect(s.applications[0].dryRun).toBe(true);
  });

  it('closes the portal even when search throws', async () => {
    const portal = new FakePortal([], {}, new Error('search broke'));
    await expect(runApply(deps(portal, config()))).rejects.toThrowError('search broke');
    expect(portal.closed).toBe(true);
  });

  it('closes the portal when login is abandoned and applies nothing', async () => {
    const portal = new FakePortal([job('1')], {}, undefined, new Error('login abandoned'));
    await expect(runApply(deps(portal, config()))).rejects.toThrowError('login abandoned');
    expect(portal.closed).toBe(true);
    expect(portal.applied).toEqual([]);
  });

  it('closes the portal when the applications ledger cannot be read', async () => {
    const portal = new FakePortal([job('1')]);
    const applications = {
      append: async () => {},
      appliedIds: async (): Promise<Set<string>> => {
        throw new Error('ledger unreadable');
      },
    };
    await expect(runApply(deps(portal, config(), stores(), { applications }))).rejects.toThrowError('ledger unreadable');
    expect(portal.closed).toBe(true);
    expect(portal.applied).toEqual([]);
  });

  it('waits once between two applications and not after the one that reaches the cap', async () => {
    const portal = new FakePortal([job('1'), job('2'), job('3')]);
    const rec = recordWaits(portal);
    const cfg = config({ MAX_APPLICATIONS_PER_RUN: '2', MIN_DELAY_MS: '250', MAX_DELAY_MS: '250' });
    const summary = await runApply(deps(portal, cfg, stores(), { sleep: rec.sleep }));
    expect(portal.applied).toEqual(['1', '2']);
    expect(summary.stoppedBecause).toBe('cap reached');
    expect(rec.waits).toEqual([250]);
    expect(rec.appliesBeforeWait).toEqual([1]);
  });

  it('does not wait after an excluded job', async () => {
    const portal = new FakePortal([job('1', 'Senior Dev'), job('2')]);
    const rec = recordWaits(portal);
    const cfg = config({ NAUKRI_EXCLUDE_TITLE_KEYWORDS: 'senior', MIN_DELAY_MS: '250', MAX_DELAY_MS: '250' });
    await runApply(deps(portal, cfg, stores(), { sleep: rec.sleep }));
    expect(portal.applied).toEqual(['2']);
    expect(rec.waits).toEqual([250]);
    expect(rec.appliesBeforeWait).toEqual([1]);
  });

  it('does not wait after a stop-requested outcome', async () => {
    const portal = new FakePortal([job('1'), job('2')], {
      '1': { status: 'skipped', reason: 'stopped_by_user', qa: [], stopRequested: true },
    });
    const rec = recordWaits(portal);
    const cfg = config({ MIN_DELAY_MS: '250', MAX_DELAY_MS: '250' });
    const summary = await runApply(deps(portal, cfg, stores(), { sleep: rec.sleep }));
    expect(summary.stoppedBecause).toBe('stopped by user');
    expect(rec.waits).toEqual([]);
  });

  it('does not wait after the job that trips the failure limit', async () => {
    const failed: ApplyOutcome = { status: 'failed', reason: 'no_outcome', qa: [] };
    const portal = new FakePortal([job('1'), job('2'), job('3')], { '1': failed, '2': failed, '3': failed });
    const rec = recordWaits(portal);
    const cfg = config({ MAX_CONSECUTIVE_FAILURES: '2', MIN_DELAY_MS: '250', MAX_DELAY_MS: '250' });
    await runApply(deps(portal, cfg, stores(), { sleep: rec.sleep }));
    expect(portal.applied).toEqual(['1', '2']);
    expect(rec.waits).toEqual([250]);
    expect(rec.appliesBeforeWait).toEqual([1]);
  });
});

describe('runApply with outcomes that are unknown after the Apply click', () => {
  const unknown: ApplyOutcome = { status: 'failed', reason: 'no_outcome', qa: [], submitAttempted: true };
  const external: ApplyOutcome = { status: 'skipped', reason: 'external_apply', qa: [] };

  /** Forty results, every third one an external apply, and every live Apply click missing the success marker. */
  function missedMarkers() {
    const jobs = Array.from({ length: 40 }, (_, i) => job(String(i + 1)));
    const outcomes = Object.fromEntries(jobs.map((j) => [j.id, Number(j.id) % 3 === 0 ? external : unknown]));
    const portal = new FakePortal(jobs, outcomes);
    const liveClicks = () => portal.applied.filter((id) => Number(id) % 3 !== 0).length;
    return { portal, liveClicks };
  }

  it('counts an unknown outcome toward the cap, so a cap of 1 makes exactly one Apply attempt', async () => {
    const { portal, liveClicks } = missedMarkers();
    const summary = await runApply(deps(portal, config({ MAX_APPLICATIONS_PER_RUN: '1', MAX_CONSECUTIVE_FAILURES: '5' })));
    expect(liveClicks()).toBe(1);
    expect(portal.applied).toEqual(['1']);
    expect(summary.stoppedBecause).toBe('cap reached');
  });

  it('stops at the failure limit when skips come between the failures', async () => {
    const { portal, liveClicks } = missedMarkers();
    const summary = await runApply(deps(portal, config({ MAX_APPLICATIONS_PER_RUN: '20', MAX_CONSECUTIVE_FAILURES: '5' })));
    expect(liveClicks()).toBe(5);
    expect(summary.stoppedBecause).toBe('5 consecutive failures (last: no_outcome), naukri selectors may have changed');
  });

  it('warns that the outcome is unknown and names the job to check', async () => {
    const { log, warnings } = captureLog();
    const portal = new FakePortal([job('1', 'React Dev', 'Acme')], { '1': unknown });
    await runApply(deps(portal, config(), stores(), { log }));
    const unknownWarnings = warnings.filter((line) => line.includes('outcome unknown'));
    expect(unknownWarnings).toHaveLength(1);
    expect(unknownWarnings[0]).toContain('outcome unknown after Apply, counted toward the cap; check on Naukri: React Dev at Acme');
  });

  it('writes submitAttempted into the record', async () => {
    const portal = new FakePortal([job('1'), job('2')], { '1': unknown });
    const s = stores();
    await runApply(deps(portal, config(), s));
    expect(s.applications.map((r) => [r.id, r.status, r.submitAttempted])).toEqual([
      ['naukri:1', 'failed', true],
      ['naukri:2', 'applied', undefined],
    ]);
  });

  it('does not count a failure from before the Apply click toward the cap', async () => {
    const portal = new FakePortal([job('1'), job('2')], { '1': { status: 'failed', reason: 'error: net::ERR_FAILED', qa: [] } });
    const summary = await runApply(deps(portal, config({ MAX_APPLICATIONS_PER_RUN: '1' })));
    expect(portal.applied).toEqual(['1', '2']);
    expect(summary).toMatchObject({ applied: 1, failed: 1, stoppedBecause: 'cap reached' });
  });

  it('counts a skip that carries submitAttempted toward the cap, and warns once', async () => {
    const { log, warnings } = captureLog();
    const skippedAfterClick: ApplyOutcome = { status: 'skipped', reason: 'already_applied', qa: [], submitAttempted: true };
    const portal = new FakePortal([job('1', 'React Dev', 'Acme'), job('2')], {
      '1': skippedAfterClick,
      '2': { status: 'failed', reason: 'no_outcome', qa: [] },
    });
    const summary = await runApply(deps(portal, config({ MAX_APPLICATIONS_PER_RUN: '1', MAX_CONSECUTIVE_FAILURES: '1' }), stores(), { log }));
    expect(portal.applied).toEqual(['1']);
    expect(summary).toMatchObject({ applied: 0, skipped: 1, failed: 0, stoppedBecause: 'cap reached' });
    const unknownWarnings = warnings.filter((line) => line.includes('outcome unknown'));
    expect(unknownWarnings).toHaveLength(1);
    expect(unknownWarnings[0]).toContain('outcome unknown after Apply, counted toward the cap; check on Naukri: React Dev at Acme');
  });

  it('leaves the failure counter alone after such a skip, so a later failure is the first one', async () => {
    const skippedAfterClick: ApplyOutcome = { status: 'skipped', reason: 'already_applied', qa: [], submitAttempted: true };
    const portal = new FakePortal([job('1'), job('2'), job('3')], {
      '1': skippedAfterClick,
      '2': { status: 'failed', reason: 'no_outcome', qa: [] },
    });
    const summary = await runApply(deps(portal, config({ MAX_APPLICATIONS_PER_RUN: '2', MAX_CONSECUTIVE_FAILURES: '2' })));
    expect(portal.applied).toEqual(['1', '2', '3']);
    expect(summary).toMatchObject({ applied: 1, skipped: 1, failed: 1, stoppedBecause: 'cap reached' });
  });

  it('does not count a skip without submitAttempted toward the cap, and does not warn about it', async () => {
    const { log, warnings } = captureLog();
    const skipped: ApplyOutcome = { status: 'skipped', reason: 'already_applied', qa: [] };
    const portal = new FakePortal([job('1'), job('2')], { '1': skipped });
    const summary = await runApply(deps(portal, config({ MAX_APPLICATIONS_PER_RUN: '1' }), stores(), { log }));
    expect(portal.applied).toEqual(['1', '2']);
    expect(summary).toMatchObject({ applied: 1, skipped: 1, stoppedBecause: 'cap reached' });
    expect(warnings.filter((line) => line.includes('outcome unknown'))).toEqual([]);
  });
});

describe('runApply consecutive failures and skips', () => {
  const failed: ApplyOutcome = { status: 'failed', reason: 'no_outcome', qa: [] };

  it('does not let a skipped job between two failures reset the count', async () => {
    const portal = new FakePortal([job('1'), job('2'), job('3'), job('4')], {
      '1': failed,
      '2': { status: 'skipped', reason: 'external_apply', qa: [] },
      '3': failed,
    });
    const summary = await runApply(deps(portal, config({ MAX_CONSECUTIVE_FAILURES: '2' })));
    expect(portal.applied).toEqual(['1', '2', '3']);
    expect(summary.stoppedBecause).toBe('2 consecutive failures (last: no_outcome), naukri selectors may have changed');
  });

  it('does not let an excluded job between two failures reset the count', async () => {
    const portal = new FakePortal([job('1'), job('2', 'Senior Dev'), job('3'), job('4')], { '1': failed, '3': failed });
    const summary = await runApply(deps(portal, config({ MAX_CONSECUTIVE_FAILURES: '2', NAUKRI_EXCLUDE_TITLE_KEYWORDS: 'senior' })));
    expect(portal.applied).toEqual(['1', '3']);
    expect(summary.stoppedBecause).toBe('2 consecutive failures (last: no_outcome), naukri selectors may have changed');
  });

  it('resets the count after a dry-run skip', async () => {
    const dry: ApplyOutcome = { status: 'skipped', reason: 'dry_run', qa: [] };
    const portal = new FakePortal([job('1'), job('2'), job('3'), job('4')], { '1': failed, '2': dry, '3': failed, '4': dry });
    const summary = await runApply(deps(portal, config({ DRY_RUN: 'true', MAX_CONSECUTIVE_FAILURES: '2' })));
    expect(portal.applied).toEqual(['1', '2', '3', '4']);
    expect(summary.stoppedBecause).toBeUndefined();
  });
});

describe('runApply with the real application store', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'jaa-run-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('does not apply again to a job applied to in an earlier run', async () => {
    const store = new ApplicationStore(join(dir, 'applications.jsonl'));
    const first = new FakePortal([job('A')]);
    await runApply(deps(first, config(), stores(), { applications: store }));
    const second = new FakePortal([job('A')]);
    const summary = await runApply(deps(second, config(), stores(), { applications: store }));
    expect(first.applied).toEqual(['A']);
    expect(second.applied).toEqual([]);
    expect(summary).toMatchObject({ applied: 0, skipped: 0, failed: 0 });
    expect((await store.readAll()).map((r) => [r.id, r.status])).toEqual([['naukri:A', 'applied']]);
  });

  it('keeps a job whose outcome was unknown after the Apply click out of a later run, and retries an earlier failure', async () => {
    const store = new ApplicationStore(join(dir, 'applications.jsonl'));
    const first = new FakePortal([job('A'), job('B')], {
      A: { status: 'failed', reason: 'no_outcome', qa: [], submitAttempted: true },
      B: { status: 'failed', reason: 'error: net::ERR_FAILED', qa: [] },
    });
    await runApply(deps(first, config(), stores(), { applications: store }));
    const second = new FakePortal([job('A'), job('B'), job('C')]);
    await runApply(deps(second, config(), stores(), { applications: store }));
    expect(first.applied).toEqual(['A', 'B']);
    expect(second.applied).toEqual(['B', 'C']);
  });
});

describe('runApply in a dry run', () => {
  it('stops with an error when the portal reports an application, after writing its record', async () => {
    const { log, errors } = captureLog();
    const portal = new FakePortal([job('1', 'React Dev', 'Acme'), job('2')]);
    const s = stores();
    const summary = await runApply(deps(portal, config({ DRY_RUN: 'true' }), s, { log }));
    expect(portal.applied).toEqual(['1']);
    expect(summary.stoppedBecause).toBe('dry run submitted an application');
    expect(s.applications.map((r) => [r.id, r.status, r.dryRun])).toEqual([['naukri:1', 'applied', true]]);
    expect(errors.join('\n')).toContain('dry run submitted an application');
    expect(errors.join('\n')).toContain('React Dev at Acme');
  });
});

describe('runApply with an answer the drawer rejected', () => {
  const name: Question = { key: 'k-name', text: 'Your name?', type: 'text', required: true };
  const ctc: Question = { key: 'k-ctc', text: 'Expected CTC in lakhs?', type: 'number', required: true };
  const notTaken: ApplyOutcome = {
    status: 'failed',
    reason: 'fill_not_accepted',
    submitAttempted: true,
    qa: [
      { question: name, answer: { text: 'Asha', source: 'rule' } },
      { question: ctc, answer: { text: 'ten', source: 'ai', confidence: 0.9 }, rejected: true },
    ],
  };

  it('writes the rejected answer as rejected and reports its question to onRejectedAnswer', async () => {
    const portal = new FakePortal([job('1')], { '1': notTaken });
    const s = stores();
    const reported: Question[] = [];
    await runApply(deps(portal, config(), s, { onRejectedAnswer: (question) => void reported.push(question) }));
    expect(s.qa.map((r) => [r.question.key, r.rejected])).toEqual([
      ['k-name', undefined],
      ['k-ctc', true],
    ]);
    expect(reported).toEqual([ctc]);
  });

  it('lets the in-run cache forget the rejected answer, so the next job asks again instead of replaying it', async () => {
    const cache = new CacheAnswerer(new Map(), 0.6);
    // As the apply command's answerer does with every answer a tier gives.
    cache.remember(ctc, { text: 'ten', source: 'ai', confidence: 0.9 });
    expect(await cache.answer(ctc, { job: job('2') })).toMatchObject({ kind: 'answer' });
    const portal = new FakePortal([job('1')], { '1': notTaken });
    await runApply(deps(portal, config(), stores(), { onRejectedAnswer: (question) => cache.forget(question.key) }));
    expect(await cache.answer(ctc, { job: job('2') })).toBeUndefined();
  });
});

describe('runApply with a fatal portal error', () => {
  it('rejects with that error, keeps the records already written, writes none for the job, and closes the portal', async () => {
    const fatal = new FatalPortalError('no login or retry can fix this');
    const portal = new FakePortal([job('1'), job('2'), job('3')], { '2': fatal });
    const s = stores();
    await expect(runApply(deps(portal, config(), s))).rejects.toBe(fatal);
    // Job 3 was never tried, job 2 has no record, and job 1 keeps its own.
    expect(portal.applied).toEqual(['1', '2']);
    expect(s.applications.map((r) => [r.id, r.status])).toEqual([['naukri:1', 'applied']]);
    expect(s.qa).toEqual([]);
    expect(portal.closed).toBe(true);
  });

  it('does not wait before the error ends the run', async () => {
    const portal = new FakePortal([job('1')], { '1': new FatalPortalError('stop') });
    const rec = recordWaits(portal);
    await expect(runApply(deps(portal, config({ MIN_DELAY_MS: '250', MAX_DELAY_MS: '250' }), stores(), { sleep: rec.sleep }))).rejects.toThrow('stop');
    expect(rec.waits).toEqual([]);
  });

  it('stops for a portal-specific kind of it, such as the Access Denied error, and shows its message as it is', async () => {
    const denied = new AccessDeniedError();
    const portal = new FakePortal([job('1'), job('2')], { '1': denied });
    const s = stores();
    await expect(runApply(deps(portal, config(), s))).rejects.toThrow(denied.message);
    expect(portal.applied).toEqual(['1']);
    expect(s.applications).toEqual([]);
    expect(portal.closed).toBe(true);
  });

  it('still turns any other thrown error into a failed record', async () => {
    const portal = new FakePortal([job('1'), job('2')], { '1': new Error('not fatal') });
    const s = stores();
    await runApply(deps(portal, config(), s));
    expect(s.applications.map((r) => [r.id, r.status])).toEqual([
      ['naukri:1', 'failed'],
      ['naukri:2', 'applied'],
    ]);
  });
});
