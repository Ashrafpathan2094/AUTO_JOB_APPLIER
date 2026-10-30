import type { Config } from '../config/env';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import type { ApplicationRecord, JobRef, Question, QuestionAnswerer } from '../core/types';
import { DRY_RUN_REASON, FatalPortalError, type ApplyOutcome, type Portal } from '../portals/portal';
import type { ApplicationStore } from '../storage/application-store';
import type { QaStore } from '../storage/qa-store';
import { randomDelayMs, sleep } from './delays';

export interface RunDeps {
  config: Config;
  portal: Portal;
  answer: QuestionAnswerer;
  applications: Pick<ApplicationStore, 'append' | 'appliedIds' | 'appliedCountsByCompany'>;
  qaStore: Pick<QaStore, 'append'>;
  log: Logger;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  shouldStop?: () => boolean;
  /**
   * Called with each question whose answer the portal rejected, after its record is written. The apply command uses it
   * to drop that answer from the in-run answer cache, so the question is asked again instead of replayed.
   */
  onRejectedAnswer?: (question: Question) => void;
}

export interface RunSummary {
  runId: string;
  applied: number;
  skipped: number;
  failed: number;
  stoppedBecause?: string;
}

export function makeRunId(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${date}-${time}`;
}

export function exclusionReason(
  job: JobRef,
  excludeTitleKeywords: string[],
  excludeCompanies: string[],
  requireTitleKeywords: string[] = [],
): string | undefined {
  const title = job.title.toLowerCase();
  const company = job.company.toLowerCase();
  const titleHit = excludeTitleKeywords.find((k) => title.includes(k.toLowerCase()));
  if (titleHit) return `excluded_title:${titleHit}`;
  // A broad search brings in roles off the candidate's stack; when required words are set, the title must carry one.
  if (requireTitleKeywords.length > 0 && !requireTitleKeywords.some((k) => title.includes(k.toLowerCase()))) {
    return 'excluded_title_missing';
  }
  const companyHit = excludeCompanies.find((c) => company.includes(c.toLowerCase()));
  if (companyHit) return `excluded_company:${companyHit}`;
  return undefined;
}

export async function runApply(deps: RunDeps): Promise<RunSummary> {
  const { config, portal, log } = deps;
  const now = deps.now ?? (() => new Date());
  const wait = deps.sleep ?? sleep;
  const runId = makeRunId(now());
  const summary: RunSummary = { runId, applied: 0, skipped: 0, failed: 0 };
  const cap = config.run.maxApplicationsPerRun;
  let countedTowardCap = 0;
  let consecutiveFailures = 0;
  // Applications per company across every run (seeded from the ledger below), so one employer's many postings cannot
  // take the whole cap, in this run or the next.
  const companyCap = config.run.maxApplicationsPerCompany;
  const perCompany = new Map<string, number>();

  try {
    // Jobs applied to in earlier runs, and jobs left with an unknown outcome after their Apply click.
    const applied = await deps.applications.appliedIds(portal.id);
    for (const [company, count] of await deps.applications.appliedCountsByCompany(portal.id)) perCompany.set(company, count);
    log.info(
      `run ${runId}: ${config.run.dryRun ? 'DRY RUN' : 'live'}, cap ${cap}, ${applied.size} jobs already applied or left with an unknown outcome`,
    );
    await portal.ensureLoggedIn();
    for await (const job of portal.search(config.naukri.filters)) {
      if (countedTowardCap >= cap) {
        summary.stoppedBecause = 'cap reached';
        break;
      }
      if (deps.shouldStop?.()) {
        summary.stoppedBecause = 'interrupted';
        break;
      }
      if (applied.has(job.id)) {
        log.debug(`skip ${job.id}: applied, or left with an unknown outcome, in an earlier run`);
        continue;
      }

      const companyKey = job.company.trim().toLowerCase();
      const excluded =
        exclusionReason(job, config.naukri.excludeTitleKeywords, config.naukri.excludeCompanies, config.naukri.requireTitleKeywords) ??
        ((perCompany.get(companyKey) ?? 0) >= companyCap ? `company_cap:${companyCap}` : undefined);
      const startedAt = now().toISOString();
      let outcome: ApplyOutcome;
      if (excluded) {
        outcome = { status: 'skipped', reason: excluded, qa: [] };
      } else {
        log.info(`applying: ${job.title} at ${job.company} (${job.id})`);
        try {
          outcome = await portal.apply(job, deps.answer, { runId });
        } catch (err) {
          // No login or retry can fix a fatal error, and a failed record would only hide it. The run ends with it, and the
          // finally below closes the portal.
          if (err instanceof FatalPortalError) throw err;
          outcome = { status: 'failed', reason: `unexpected error: ${describeFailure(err)}`, qa: [] };
        }
      }
      const finishedAt = now().toISOString();

      const applicationId = `${portal.id}:${job.id}`;
      const record: ApplicationRecord = {
        id: applicationId,
        runId,
        portal: portal.id,
        // The job as its page described it, when the page was read; otherwise as the search gave it.
        job: outcome.job ?? job,
        status: outcome.status,
        reason: outcome.reason,
        questionsAsked: outcome.qa.length,
        dryRun: config.run.dryRun,
        startedAt,
        finishedAt,
        screenshot: outcome.screenshot,
        submitAttempted: outcome.submitAttempted,
      };
      await deps.applications.append(record);
      for (const pair of outcome.qa) {
        const { question, answer } = pair;
        await deps.qaStore.append({ applicationId, runId, question, answer, at: finishedAt, ...(pair.rejected ? { rejected: true } : {}) });
        if (pair.rejected) deps.onRejectedAnswer?.(question);
      }

      summary[outcome.status] += 1;
      log.info(`${outcome.status}: ${job.title} at ${job.company}${outcome.reason ? ` (${outcome.reason})` : ''}`);

      const dryRunSkip = outcome.status === 'skipped' && outcome.reason === DRY_RUN_REASON;
      // After the Apply click the job may have been submitted, whatever the outcome reads (a skip can follow a lost session
      // too). So any other outcome that carries submitAttempted counts toward the cap like an application.
      const unknownAfterApply = outcome.status !== 'applied' && outcome.submitAttempted === true;
      // Only an applied job, or a failure after the click, is kept out of this run's later attempts, as the ledger does.
      if (outcome.status === 'applied' || (outcome.status === 'failed' && unknownAfterApply)) applied.add(job.id);
      if (outcome.status === 'applied' || dryRunSkip || unknownAfterApply) {
        countedTowardCap += 1;
        perCompany.set(companyKey, (perCompany.get(companyKey) ?? 0) + 1);
      }
      if (unknownAfterApply) {
        log.warn(`outcome unknown after Apply, counted toward the cap; check on Naukri: ${job.title} at ${job.company}`);
      }

      if (config.run.dryRun && outcome.status === 'applied') {
        // A dry run must never submit. This one did (the Apply click submitted by itself, against the portal's setting),
        // so nothing more is tried.
        summary.stoppedBecause = 'dry run submitted an application';
        log.error(`run ${runId}: dry run submitted an application to ${job.title} at ${job.company}, stopping the run`);
        break;
      }

      if (outcome.status === 'failed') {
        consecutiveFailures += 1;
        if (consecutiveFailures >= config.run.maxConsecutiveFailures) {
          // The reason is cut to one clean line: this text is printed as it is when the run ends.
          const last = (outcome.reason && describeFailure(outcome.reason)) || 'no reason given';
          summary.stoppedBecause = `${consecutiveFailures} consecutive failures (last: ${last}), ${portal.id} selectors may have changed`;
          log.error(`run ${runId}: ${summary.stoppedBecause}`);
          break;
        }
      } else if (outcome.status === 'applied' || dryRunSkip) {
        // Only a submission, real or dry run, shows the flow works. Any other skip (excluded, external, already applied,
        // skipped by the person) says nothing about it, so it neither adds to the failure count nor resets it.
        consecutiveFailures = 0;
      }

      if (outcome.stopRequested) {
        summary.stoppedBecause = 'stopped by user';
        break;
      }
      if (countedTowardCap >= cap) {
        summary.stoppedBecause = 'cap reached';
        break;
      }
      if (deps.shouldStop?.()) {
        summary.stoppedBecause = 'interrupted';
        break;
      }
      if (!excluded) await wait(randomDelayMs(config.run.minDelayMs, config.run.maxDelayMs));
    }
  } finally {
    await portal.close();
  }

  log.info(
    `run ${runId}: applied ${summary.applied}, skipped ${summary.skipped}, failed ${summary.failed}` +
      (summary.stoppedBecause ? `, stopped: ${summary.stoppedBecause}` : ''),
  );
  return summary;
}
