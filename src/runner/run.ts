import { siteRunSettings, type Config } from '../config/env';
import { describeFailure } from '../core/failure-text';
import { descriptionText, extractContacts } from '../core/jd-contacts';
import type { Logger } from '../core/logger';
import type { ApplicationRecord, JobRef, PortalId, Question, QuestionAnswerer, RunCounts, RunEvent } from '../core/types';
import { DRY_RUN_REASON, EXTERNAL_APPLY_REASON, FatalPortalError, type ApplyOutcome, type Portal } from '../portals/portal';
import { indiaDay, siteInfo } from '../portals/sites';
import type { ApplicationStore } from '../storage/application-store';
import type { JdContactsStore } from '../storage/jd-contacts-store';
import type { JdTextStore } from '../storage/jd-text-store';
import type { QaStore } from '../storage/qa-store';
import type { RunStore } from '../storage/run-store';
import { randomDelayMs, sleep } from './delays';
import { startHeartbeat } from './heartbeat';

export interface RunDeps {
  config: Config;
  portal: Portal;
  answer: QuestionAnswerer;
  applications: Pick<ApplicationStore, 'append' | 'appliedIds' | 'appliedCountsByCompany' | 'appliedCountsByDay' | 'recordedIds'>;
  /** Jobs the owner marked on the dashboard as applied to by hand, by job id: the run never applies to them. */
  appliedByHand?: ReadonlySet<string>;
  qaStore: Pick<QaStore, 'append'>;
  /** Where the run writes its start and its end, so the dashboard can list runs and tell one in progress. */
  runs: Pick<RunStore, 'append'>;
  /** The file the run rewrites every 30 seconds while it is going and deletes when it ends. */
  runStatePath: string;
  log: Logger;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  shouldStop?: () => boolean;
  /**
   * Asked where shouldStop is, before and after each job: a reason to end the run there, or undefined to go on. The apply
   * command gives one once no AI provider can write Wellfound's notes, which every later job would need too. The run logs the
   * reason once and records it as why it stopped.
   */
  stopReason?: () => string | undefined;
  /**
   * Called with each question whose answer the portal rejected, after its record is written. The apply command uses it
   * to drop that answer from the in-run answer cache, so the question is asked again instead of replayed.
   */
  onRejectedAnswer?: (question: Question) => void;
  /**
   * Awaited once the search has ended (by a cap, an interruption, or running out of jobs), while the portal is still open and
   * before it is closed: the place for work that needs the browser, such as syncing statuses. It is not called when the run
   * ends with an error, and an error it throws is logged and never turns the run into a failure.
   */
  afterRun?: (portal: Portal) => Promise<void>;
  /** Where the links and email addresses found in each job's description are kept (`jd-contacts.jsonl`). Left out, none are kept. */
  jdContacts?: Pick<JdContactsStore, 'record'>;
  /** Where the full text of a description holding an email address is kept, for the Emails page's emails. */
  jdTexts?: Pick<JdTextStore, 'record'>;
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

/**
 * Refused applications in a row that stop a run. One can be the job's own trouble or a passing error; a second means the
 * site refuses every application, as Naukri does once the day's limit is used up.
 */
const REFUSALS_IN_A_ROW_TO_STOP = 2;

/** The reason text before any colon, so `excluded_title:senior` counts with every other excluded title. */
export function reasonKey(reason: string | undefined): string {
  const key = (reason ?? '').split(':', 1)[0].trim();
  return key === '' ? 'unknown' : key;
}

/** A line for runs.jsonl, carrying the settings the run was started under. */
function runEvent(config: Config, portalId: PortalId, runId: string, event: RunEvent['event'], at: Date): RunEvent {
  // The site's own search, exclusions, dry-run line, and caps; the company limit and the failure limit are shared.
  const site = siteRunSettings(config, portalId);
  const { filters } = site;
  return {
    runId,
    portal: portalId,
    event,
    at: at.toISOString(),
    dryRun: site.dryRun,
    filters: {
      keywords: [...filters.keywords],
      locations: [...filters.locations],
      experienceYears: filters.experienceYears,
      jobAgeDays: filters.jobAgeDays,
      maxPages: filters.maxPages,
      excludeTitleKeywords: [...site.excludeTitleKeywords],
      requireTitleKeywords: [...site.requireTitleKeywords],
      excludeCompanies: [...site.excludeCompanies],
    },
    caps: {
      perRun: site.maxApplicationsPerRun,
      perCompany: config.run.maxApplicationsPerCompany,
      perDay: site.maxApplicationsPerDay,
      consecutiveFailures: config.run.maxConsecutiveFailures,
    },
  };
}

function runCounts(summary: RunSummary, skippedByReason: ReadonlyMap<string, number>, portal: Portal, log: Logger): RunCounts {
  let stats: Record<string, number> = {};
  try {
    stats = portal.stats?.() ?? {};
  } catch (err) {
    log.debug(`could not read the portal's counts (${describeFailure(err)})`);
  }
  return {
    applied: summary.applied,
    skipped: Object.fromEntries(skippedByReason),
    failed: summary.failed,
    leftOutCompanySite: stats.leftOutCompanySite ?? 0,
    leftOutUntrusted: stats.leftOutUntrusted ?? 0,
  };
}

/** Writing the run's record is bookkeeping: a failure is logged and never stops the run or hides what ended it. */
async function recordRunEvent(deps: Pick<RunDeps, 'runs' | 'log'>, event: RunEvent): Promise<void> {
  try {
    await deps.runs.append(event);
  } catch (err) {
    deps.log.warn(`could not write the run's ${event.event} line (${describeFailure(err)})`);
  }
}

export async function runApply(deps: RunDeps): Promise<RunSummary> {
  const { config, portal, log } = deps;
  const now = deps.now ?? (() => new Date());
  const wait = deps.sleep ?? sleep;
  const runId = makeRunId(now());
  const summary: RunSummary = { runId, applied: 0, skipped: 0, failed: 0 };
  // The site's own search, exclusions, dry-run line, caps, and delays; the company limit and the failure limit are shared.
  const site = siteRunSettings(config, portal.id);
  const siteName = siteInfo(portal.id).name;
  const cap = site.maxApplicationsPerRun;
  let countedTowardCap = 0;
  let consecutiveFailures = 0;
  // Applications the site refused since the last one that went through (see REFUSALS_IN_A_ROW_TO_STOP).
  let refusedInARow = 0;
  // Applications per company across every run (seeded from the ledger below), so one employer's many postings cannot
  // take the whole cap, in this run or the next.
  const companyCap = config.run.maxApplicationsPerCompany;
  const perCompany = new Map<string, number>();
  // Applications per day (seeded from the ledger below), since a site takes only so many a day (Naukri: 50, those made by hand
  // included) and refuses the rest until midnight. A run that goes past midnight counts the new day from zero.
  const dailyCap = site.maxApplicationsPerDay;
  const perDay = new Map<string, number>();
  const madeToday = (): number => perDay.get(indiaDay(now().toISOString())) ?? 0;
  const dailyLimitReason = (): string =>
    `${siteName} daily limit of ${dailyCap} reached (${madeToday()} applications made today, India time${site.dryRun ? ", this dry run's included" : ''}); ` +
    'the next run can apply after midnight';
  // Skipped jobs by reason, for the run's closing line in runs.jsonl.
  const skippedByReason = new Map<string, number>();
  /** True, with the reason recorded and logged once, when the caller asks the run to stop (see RunDeps.stopReason). */
  const stoppedByCaller = (): boolean => {
    const reason = deps.stopReason?.();
    if (reason === undefined) return false;
    summary.stoppedBecause = reason;
    log.warn(`run ${runId}: ${reason}`);
    return true;
  };

  await recordRunEvent(deps, runEvent(config, portal.id, runId, 'started', now()));
  const heartbeat = startHeartbeat({ path: deps.runStatePath, runId, now, log });
  // When the loop ended, so the run's length does not include whatever is done after it.
  let endedAt: Date | undefined;
  let failure: string | undefined;

  try {
    // Jobs applied to in earlier runs, and jobs left with an unknown outcome after their Apply click.
    const applied = await deps.applications.appliedIds(portal.id);
    let byHand = 0;
    for (const id of deps.appliedByHand ?? []) {
      if (applied.has(id)) continue;
      applied.add(id);
      byHand += 1;
    }
    // Jobs the ledger already has a record of: a company-site job the search leaves out is recorded the first time only.
    const recorded = await deps.applications.recordedIds(portal.id);
    for (const [company, count] of await deps.applications.appliedCountsByCompany(portal.id)) perCompany.set(company, count);
    for (const [day, count] of await deps.applications.appliedCountsByDay(portal.id, indiaDay)) perDay.set(day, count);
    log.info(
      `run ${runId}: ${siteName}, ${site.dryRun ? 'DRY RUN' : 'live'}, cap ${cap}, daily limit ${dailyCap} with ${madeToday()} made today, ${applied.size} jobs already applied or left with an unknown outcome${byHand > 0 ? ` (${byHand} of them applied by you by hand)` : ''}`,
    );
    let leftOutRecorded = 0;
    // The company-site jobs the search left out, recorded once each as skipped, so the Skipped page lists them with their link.
    // They are not counted as skipped in the run's numbers: those count them as left out, as before.
    const recordLeftOut = async (): Promise<void> => {
      for (const job of portal.takeLeftOut?.() ?? []) {
        if (recorded.has(job.id) || applied.has(job.id)) continue;
        recorded.add(job.id);
        const at = now().toISOString();
        await deps.applications.append({
          id: `${portal.id}:${job.id}`,
          runId,
          portal: portal.id,
          job,
          status: 'skipped',
          reason: EXTERNAL_APPLY_REASON,
          questionsAsked: 0,
          dryRun: site.dryRun,
          startedAt: at,
          finishedAt: at,
        });
        leftOutRecorded += 1;
      }
    };
    await portal.ensureLoggedIn();
    for await (const job of portal.search(site.filters)) {
      await recordLeftOut();
      if (countedTowardCap >= cap) {
        summary.stoppedBecause = 'cap reached';
        break;
      }
      if (madeToday() >= dailyCap) {
        summary.stoppedBecause = dailyLimitReason();
        break;
      }
      if (deps.shouldStop?.()) {
        summary.stoppedBecause = 'interrupted';
        break;
      }
      if (stoppedByCaller()) break;
      if (applied.has(job.id)) {
        log.debug(`skip ${job.id}: applied, or left with an unknown outcome, in an earlier run`);
        continue;
      }

      const companyKey = job.company.trim().toLowerCase();
      const excluded =
        exclusionReason(job, site.excludeTitleKeywords, site.excludeCompanies, site.requireTitleKeywords) ??
        ((perCompany.get(companyKey) ?? 0) >= companyCap ? `company_cap:${companyCap}` : undefined);
      const startedAt = now().toISOString();
      let outcome: ApplyOutcome;
      if (excluded) {
        outcome = { status: 'skipped', reason: excluded, qa: [] };
      } else {
        log.info(`applying: ${job.title} at ${job.company} (${job.id})`);
        try {
          outcome = await portal.apply(job, deps.answer, { runId, ...(deps.shouldStop ? { shouldStop: deps.shouldStop } : {}) });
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
        dryRun: site.dryRun,
        startedAt,
        finishedAt,
        screenshot: outcome.screenshot,
        submitAttempted: outcome.submitAttempted,
        blockedBy: outcome.blockedBy,
      };
      await deps.applications.append(record);
      recorded.add(job.id);
      for (const pair of outcome.qa) {
        const { question, answer } = pair;
        await deps.qaStore.append({ applicationId, runId, question, answer, at: finishedAt, ...(pair.rejected ? { rejected: true } : {}) });
        if (pair.rejected) deps.onRejectedAnswer?.(question);
      }
      if (deps.jdContacts && outcome.description) {
        // The links and addresses in the job's description, for the dashboard's Links and Emails pages. Counted in the log,
        // never named there; a failure here never changes the job's outcome.
        try {
          const found = extractContacts(outcome.description);
          if (found.length > 0) {
            await deps.jdContacts.record(outcome.job ?? job, found, finishedAt);
            // A description holding an address is kept whole, so an email to that address can be written from all of it.
            if (deps.jdTexts && found.some((contact) => contact.kind === 'email')) {
              await deps.jdTexts.record(outcome.job ?? job, descriptionText(outcome.description), finishedAt);
            }
            const links = found.filter((contact) => contact.kind === 'link').length;
            const emails = found.length - links;
            log.info(`found ${links} link${links === 1 ? '' : 's'} and ${emails} email address${emails === 1 ? '' : 'es'} in the description of ${job.title}`);
          }
        } catch (err) {
          log.warn(`could not save the links and email addresses of a job description (${describeFailure(err)})`);
        }
      }

      summary[outcome.status] += 1;
      if (outcome.status === 'skipped') {
        const key = reasonKey(outcome.reason);
        skippedByReason.set(key, (skippedByReason.get(key) ?? 0) + 1);
      }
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
        const day = indiaDay(finishedAt);
        perDay.set(day, (perDay.get(day) ?? 0) + 1);
      }
      if (unknownAfterApply) {
        log.warn(`outcome unknown after Apply, counted toward the cap; check on ${siteName}: ${job.title} at ${job.company}`);
      }

      if (site.dryRun && outcome.status === 'applied') {
        // A dry run must never submit. This one did (the Apply click submitted by itself, against the portal's setting),
        // so nothing more is tried.
        summary.stoppedBecause = 'dry run submitted an application';
        log.error(`run ${runId}: dry run submitted an application to ${job.title} at ${job.company}, stopping the run`);
        break;
      }

      if (outcome.refusal !== undefined) {
        // A refusal says nothing about the selectors, so it stays out of the failure count. Nothing was submitted, so a later
        // run tries the job again.
        refusedInARow += 1;
        if (refusedInARow >= REFUSALS_IN_A_ROW_TO_STOP) {
          summary.stoppedBecause =
            `${siteName} refused ${refusedInARow} applications in a row ("${outcome.refusal}") with ${madeToday()} made today: its ` +
            'daily limit is likely used up, those made by hand included; the next run can apply after midnight, India time';
          log.warn(`run ${runId}: ${summary.stoppedBecause}`);
          break;
        }
        log.warn(`${siteName} refused the application, so nothing was sent and a later run tries it again; one more refusal in a row stops the run`);
      } else if (outcome.status === 'failed') {
        consecutiveFailures += 1;
        if (consecutiveFailures >= config.run.maxConsecutiveFailures) {
          // The reason is cut to one clean line: this text is printed as it is when the run ends.
          const last = (outcome.reason && describeFailure(outcome.reason)) || 'no reason given';
          summary.stoppedBecause = `${consecutiveFailures} consecutive failures (last: ${last}), ${siteName} selectors may have changed`;
          log.error(`run ${runId}: ${summary.stoppedBecause}`);
          break;
        }
      } else if (outcome.status === 'applied' || dryRunSkip) {
        // Only a submission, real or dry run, shows the flow works and that the site takes applications. Any other skip
        // (excluded, external, already applied, skipped by the person) says nothing about either, so it neither adds to the
        // failure and refusal counts nor resets them.
        consecutiveFailures = 0;
        refusedInARow = 0;
      }

      if (outcome.stopRequested) {
        summary.stoppedBecause = outcome.stopReason ?? 'stopped by user';
        break;
      }
      if (countedTowardCap >= cap) {
        summary.stoppedBecause = 'cap reached';
        break;
      }
      if (madeToday() >= dailyCap) {
        summary.stoppedBecause = dailyLimitReason();
        break;
      }
      if (deps.shouldStop?.()) {
        summary.stoppedBecause = 'interrupted';
        break;
      }
      if (stoppedByCaller()) break;
      if (!excluded) await wait(randomDelayMs(site.minDelayMs, site.maxDelayMs));
    }
    await recordLeftOut();
    if (leftOutRecorded > 0) {
      const jobs = leftOutRecorded === 1 ? 'job that applies' : 'jobs that apply';
      log.info(`recorded ${leftOutRecorded} new ${jobs} on the company site, for the dashboard's Skipped page`);
    }
    endedAt = now();
    if (deps.afterRun) {
      try {
        await deps.afterRun(portal);
      } catch (err) {
        // The run is over and on record. What is done after it must not turn it into a failure.
        log.warn(`run ${runId}: the step after the run failed (${describeFailure(err)})`);
      }
    }
  } catch (err) {
    // However the run ends, its line says why. The error goes on up, to be reported as before.
    failure = `error: ${describeFailure(err)}`;
    throw err;
  } finally {
    try {
      await portal.close();
    } finally {
      await recordRunEvent(deps, {
        ...runEvent(config, portal.id, runId, 'finished', endedAt ?? now()),
        counts: runCounts(summary, skippedByReason, portal, log),
        stoppedBecause: summary.stoppedBecause ?? failure,
      });
      // Last, so the state file is there until the run's end is on record: a run without it and without an end line has died.
      await heartbeat.stop();
    }
  }

  log.info(
    `run ${runId}: applied ${summary.applied}, skipped ${summary.skipped}, failed ${summary.failed}` +
      (summary.stoppedBecause ? `, stopped: ${summary.stoppedBecause}` : ''),
  );
  return summary;
}
