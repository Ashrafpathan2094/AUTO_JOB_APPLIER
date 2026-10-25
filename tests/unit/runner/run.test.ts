import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../../src/config/env';
import { createLogger } from '../../../src/core/logger';
import type { ApplicationRecord, JobRef, QaRecord, QuestionAnswerer, SearchFilters } from '../../../src/core/types';
import type { ApplyOutcome, Portal } from '../../../src/portals/portal';
import { exclusionReason, makeRunId, runApply, type RunDeps } from '../../../src/runner/run';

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
