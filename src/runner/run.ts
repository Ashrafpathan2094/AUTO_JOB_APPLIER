import { siteRunSettings, type Config } from '../config/env';
import { describeFailure } from '../core/failure-text';
import { descriptionText, extractContacts } from '../core/jd-contacts';
import { jobGroupKey } from '../core/job-group';
import { isMessageable } from '../whatsapp/recipients';
import type { Logger } from '../core/logger';
import type { ApplicationRecord, JobMatch, JobRef, PortalId, Question, QuestionAnswerer, RunCounts, RunEvent } from '../core/types';
import type { MatchJob } from '../matching/job-matcher';
import { COMPANY_SITE_LIMIT_REASON } from '../matching/run-matching';
import { lowMatchReason } from '../portals/match-gate';
import {
  DRY_RUN_REASON,
  EXTERNAL_APPLY_REASON,
  FatalPortalError,
  LOW_MATCH_REASON,
  MATCH_UNSCORED_REASON,
  type ApplyOutcome,
  type CompanySiteOutcome,
  type CompanySiteRead,
  type Portal,
} from '../portals/portal';
import { indiaDay, siteInfo } from '../portals/sites';
import type { ApplicationStore } from '../storage/application-store';
import { COMPANY_SITE_RESULTS, type CompanySiteOpen, type CompanySiteResult, type CompanySiteStore } from '../storage/company-site-store';
import type { JdContactsStore } from '../storage/jd-contacts-store';
import type { JdTextStore } from '../storage/jd-text-store';
import type { JobMatchLine } from '../storage/job-match-store';
import type { QaStore } from '../storage/qa-store';
import type { RunStore } from '../storage/run-store';
import { randomDelayMs, sleep } from './delays';
import { startHeartbeat } from './heartbeat';

export interface RunDeps {
  config: Config;
  portal: Portal;
  answer: QuestionAnswerer;
  /** Told the run's id as soon as it is made, so the AI usage log can name the run its calls belong to. */
  onRunId?: (runId: string) => void;
  /**
   * The ledger. `readAll` finds the openings of the jobs the owner applied to by hand (none of whose postings is applied to or
   * opened), the company of each job whose company-site open the site took as an application, with the company-site scores
   * (freshMatches) the opening of each scored job, and, with knownLowMatch and companySiteMinScore both given, the jobs whose
   * newest record is a company-site skip, in place of `recordedIds`.
   */
  applications: Pick<ApplicationStore, 'append' | 'appliedIds' | 'appliedCountsByCompany' | 'appliedCountsByDay' | 'recordedIds' | 'readAll'>;
  /** Jobs the owner marked on the dashboard as applied to by hand, by job id: the run never applies to them. */
  appliedByHand?: ReadonlySet<string>;
  /**
   * Jobs the owner discarded on the dashboard, by job id: the run never applies to them, or to a posting of their opening, nor
   * opens them on their company site; it passes such a posting over with no record, as it does a by-hand opening.
   */
  discarded?: ReadonlySet<string>;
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
   * command gives one once no AI provider can write Wellfound's notes, or score jobs (AI_MATCH_JOBS), which every later job
   * would need too. The run logs the reason once and records it as why it stopped.
   */
  stopReason?: () => string | undefined;
  /**
   * The stored match of a job whose score, made from this run's resume text, is below AI_MATCH_MIN_SCORE; else undefined. Such
   * a job is skipped as low_match before its page is opened, with that match on its record, as an excluded job is skipped.
   * Left out (AI_MATCH_JOBS off), no job is skipped so. The title and company are for the line it logs. With the press going by
   * the score (companySiteMinScore), a job whose newest record is a company-site skip is not asked about: it goes on to its
   * page, where it either stays a company-site skip (`external_apply`) with its stored score, or, when it can now be applied to
   * on the site, is skipped as low_match by the applications' own gate on the same stored score, with no request.
   */
  knownLowMatch?: (job: Pick<JobRef, 'portal' | 'id' | 'title' | 'company'>) => JobMatch | undefined;
  /**
   * The job's stored score made from this run's resume text (in this run or an earlier one), whatever its value; else
   * undefined. Recorded on an outcome the portal built without the match, as after a lost session once the job was scored.
   * Left out (AI_MATCH_JOBS off), only the outcome's own match is recorded.
   */
  knownMatch?: (job: Pick<JobRef, 'portal' | 'id'>) => JobMatch | undefined;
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
  /**
   * Where each company-site job the run opens on its own site is kept (`company-site-opens.jsonl`; spec 2026-11-08, section
   * 2.4). This site's opens that the site took as applications (`marked`) count toward its daily limit, as applications do. Left
   * out, no job is opened and no open is counted.
   */
  companySites?: Pick<CompanySiteStore, 'readAll' | 'append'>;
  /**
   * Scores a company-site job whose page the run reads once its applications are done (AI_MATCH_COMPANY_SITE_JOBS; spec
   * 2026-11-20, section 3.3): the run matcher's entry for such jobs, which never throws and never stops the run. Left out (the
   * site not listed, or no AI provider), no company-site job's page is read.
   */
  scoreCompanySite?: MatchJob;
  /** The company-site scores the run has left: 0 once its AI_MATCH_COMPANY_SITE_MAX_PER_RUN is spent, or no AI provider can score. */
  companySiteLeft?: () => number;
  /**
   * The scores made from the run's resume text, by `<site>:<jobId>`, those made in this run included: an opening any of whose
   * postings has one is not read again, and its newest decides whether the opening is opened. Left out, no opening has a score.
   */
  freshMatches?: () => ReadonlyMap<string, Pick<JobMatchLine, 'score' | 'at'>>;
  /**
   * The least score (AI_MATCH_MIN_SCORE) an opening needs for its company-site job to be opened on its site, set whenever the
   * site is listed in AI_MATCH_COMPANY_SITE_JOBS, an AI provider or not: an opening scored lower, or with no score from the
   * run's resume text, is not opened. With no provider nothing is scored in the run, so only an opening an earlier run scored
   * at or above it, from the same resume text, is opened. Left out, the opens are as before.
   */
  companySiteMinScore?: number;
}

export interface RunSummary {
  runId: string;
  applied: number;
  skipped: number;
  failed: number;
  stoppedBecause?: string;
  /**
   * The phone numbers with a country code that the descriptions this run read held, in memory only (never logged): what
   * WHATSAPP_SEND_FROM_RUNS writes and sends messages for once the run is done.
   */
  phones: string[];
  /**
   * True when the run ran its course: the search ran out, or the run's cap or the day's limit was reached. False after Ctrl+C, a
   * stop request, refusals or failures in a row, or a dry run that submitted (an error thrown ends runApply before it returns).
   */
  completed: boolean;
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

/**
 * Jobs in a row the match gate could not score (AI_MATCH_JOBS) that stop a run: a description that is never read means the
 * site's page or reply has changed, and a model that never gives usable JSON would spend two requests and a page load on every
 * job, applying to nothing.
 */
const UNSCORED_IN_A_ROW_TO_STOP = 3;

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

/**
 * The results that settle an opening: its site was opened, or showed the job applied already. An opening with an open that
 * ended so is never opened again; one that ended `failed` or `no_button` stays unsettled, and a later run whose search meets
 * it again opens it again.
 */
const SETTLED_RESULTS: ReadonlySet<CompanySiteResult> = new Set<CompanySiteResult>(['marked', 'opened', 'already_applied']);

/** Company-site opens failed in a row that end a run's opens: a page that changed would fail every one, a pause and a load each. */
const OPEN_FAILURES_IN_A_ROW_TO_STOP = 3;

/**
 * Company-site jobs in a row that gave no description or no score that end a run's company-site scores: a page that changed
 * gives no description on every job, and a model that never gives usable JSON spends a request on each.
 */
const UNSCORED_COMPANY_SITE_JOBS_IN_A_ROW_TO_STOP = 3;

/** A company's name as the per-company limit counts it: trimmed, in lower case. */
const companyKey = (company: string): string => company.trim().toLowerCase();

/**
 * The openings (core/job-group) of the jobs of one site the owner marked on the dashboard as applied to by hand, by their records
 * in the ledger: no posting of such an opening is opened on its site.
 */
function openingsAppliedByHand(records: readonly ApplicationRecord[], portal: PortalId, byHand: ReadonlySet<string>): Set<string> {
  const keys = new Set<string>();
  for (const record of records) {
    if (record.portal === portal && byHand.has(record.job.id)) keys.add(jobGroupKey(portal, record.job.title, record.job.company));
  }
  return keys;
}

/**
 * The openings (core/job-group) of the jobs of one site the owner discarded on the dashboard, by their records in the ledger: no
 * posting of such an opening is applied to or opened on its site, the same grouping as the openings applied by hand.
 */
export function openingsDiscarded(records: readonly ApplicationRecord[], portal: PortalId, discarded: ReadonlySet<string>): Set<string> {
  return openingsAppliedByHand(records, portal, discarded);
}

/**
 * The jobs of one site whose newest record in the ledger (the last in the file) is a company-site skip (`external_apply`). Such a
 * job keeps that reason when it is scored, so the low-match pre-skip passes it over.
 */
function companySiteSkipIds(records: readonly ApplicationRecord[], portal: PortalId): Set<string> {
  const newest = new Map<string, ApplicationRecord>();
  for (const record of records) if (record.portal === portal) newest.set(record.job.id, record);
  const ids = new Set<string>();
  for (const [id, record] of newest) if (record.status === 'skipped' && reasonKey(record.reason) === EXTERNAL_APPLY_REASON) ids.add(id);
  return ids;
}

/** Opens counted by result, in the store's order of results, such as "marked 3, no_button 1"; "none" when there were none. */
function openCounts(counts: ReadonlyMap<CompanySiteResult, number>): string {
  const parts = COMPANY_SITE_RESULTS.filter((result) => (counts.get(result) ?? 0) > 0).map((result) => `${result} ${counts.get(result)}`);
  return parts.length > 0 ? parts.join(', ') : 'none';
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
  deps.onRunId?.(runId);
  const summary: RunSummary = { runId, applied: 0, skipped: 0, failed: 0, phones: [], completed: false };
  const runPhones = new Set<string>();
  // The site's own search, exclusions, dry-run line, caps, and delays; the company limit and the failure limit are shared.
  const site = siteRunSettings(config, portal.id);
  const siteName = siteInfo(portal.id).name;
  const cap = site.maxApplicationsPerRun;
  let countedTowardCap = 0;
  let consecutiveFailures = 0;
  // Applications the site refused since the last one that went through (see REFUSALS_IN_A_ROW_TO_STOP).
  let refusedInARow = 0;
  // Jobs the match gate could not score since the last one it scored (see UNSCORED_IN_A_ROW_TO_STOP).
  let unscoredInARow = 0;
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
  // Set when the loop ends at the run's cap or the day's limit: like the search running out, that is the run running its
  // course, after which the company-site jobs are opened. After any other stop none of them is opened.
  let endedAtLimit = false;
  /** True, with the reason recorded, once the run's cap or the day's limit is reached. */
  const atLimit = (): boolean => {
    if (countedTowardCap >= cap) summary.stoppedBecause = 'cap reached';
    else if (madeToday() >= dailyCap) summary.stoppedBecause = dailyLimitReason();
    else return false;
    endedAtLimit = true;
    return true;
  };
  // The company-site jobs met in this run, one per opening (core/job-group), the first posting seen of each: once the run's
  // jobs are done, each is scored (scoreCompanySiteJobs) and opened on its own site (openCompanySiteJobs).
  const companySiteJobs = new Map<string, JobRef>();
  // Company-site postings the site's exclusions leave out: never opened, since on Naukri an open is an application, and a
  // company follow. A later posting of the same opening that is not excluded can still be kept.
  let excludedFromOpens = 0;
  const keepCompanySiteJob = (job: JobRef): void => {
    if (exclusionReason(job, site.excludeTitleKeywords, site.excludeCompanies, site.requireTitleKeywords) !== undefined) {
      excludedFromOpens += 1;
      return;
    }
    const key = jobGroupKey(portal.id, job.title, job.company);
    if (!companySiteJobs.has(key)) companySiteJobs.set(key, job);
  };
  // The openings (core/job-group) any posting of which the owner marked applied by hand, found at the start of the run: none of
  // their postings is applied to or opened on its site.
  let handOpenings: ReadonlySet<string> = new Set<string>();
  // The same for the openings the owner discarded: not applied to or opened either, but a posting the run meets is recorded as skipped.
  let discardedOpenings: ReadonlySet<string> = new Set<string>();
  // Set once a Ctrl+C after the run's jobs is recorded as its stop, so it is recorded once.
  let interruptRecorded = false;
  // Set once the company-site scores have jobs to read: a Ctrl+C from then until they end came while they were being made.
  let scoresBegun = false;
  /**
   * Records a Ctrl+C after the run's jobs as its stop, once, in the words of the step it cut short. One that came while the
   * company-site scores were being made says so, after the run's own reason (its cap, say) when there is one; the opens keep
   * their own words: the run's reason and that the opens were cut short, or `interrupted`.
   */
  const recordInterrupt = (step: 'scores' | 'opens'): void => {
    if (interruptRecorded) return;
    interruptRecorded = true;
    if (step === 'scores') {
      summary.stoppedBecause = summary.stoppedBecause ? `${summary.stoppedBecause}; company-site scores interrupted` : 'company-site scores interrupted';
      return;
    }
    summary.stoppedBecause = summary.stoppedBecause ? `${summary.stoppedBecause}; company-site opens interrupted` : 'interrupted';
  };

  /**
   * Keeps the links, addresses, and phone numbers in a job's description, for the dashboard's Links, Emails, and Phones pages.
   * Counted in the log, never named there; a failure here never changes the job's outcome. `title` names the job in the log line.
   */
  const keepContacts = async (description: ApplyOutcome['description'], job: JobRef, at: string, title: string): Promise<void> => {
    const contacts = deps.jdContacts;
    if (!contacts || !description) return;
    try {
      const found = extractContacts(description);
      if (found.length > 0) {
        await contacts.record(job, found, at);
        for (const contact of found) if (contact.kind === 'phone' && isMessageable(contact.value)) runPhones.add(contact.value);
        summary.phones = [...runPhones];
        // A description holding an address or a phone number is kept whole, so an email or a WhatsApp message to it can be written from all of it.
        if (deps.jdTexts && found.some((contact) => contact.kind === 'email' || contact.kind === 'phone')) {
          await deps.jdTexts.record(job, descriptionText(description), at);
        }
        const links = found.filter((contact) => contact.kind === 'link').length;
        const phones = found.filter((contact) => contact.kind === 'phone').length;
        const emails = found.length - links - phones;
        log.info(
          `found ${links} link${links === 1 ? '' : 's'}, ${emails} email address${emails === 1 ? '' : 'es'}, and ${phones} phone number${phones === 1 ? '' : 's'} in the description of ${title}`,
        );
      }
    } catch (err) {
      log.warn(`could not save the links, email addresses, and phone numbers of a job description (${describeFailure(err)})`);
    }
  };

  /** Notes that a job's id stands under an opening. An id may stand under two, when its page gave a title the search did not. */
  const addOpening = (openings: Map<string, Set<string>>, id: string, key: string): void => {
    const keys = openings.get(id) ?? new Set<string>();
    keys.add(key);
    openings.set(id, keys);
  };
  // The openings each job id of this site stands under in the ledger, read once a run, when the scores first need it: the
  // scores and the opens share the one reading, and the records the scores add are added to it. A reading that failed fails
  // again for the opens, so a ledger that could not be read never lets them press without the scores.
  let ledgerOpenings: Promise<Map<string, Set<string>>> | undefined;
  const readLedgerOpenings = (): Promise<Map<string, Set<string>>> =>
    (ledgerOpenings ??= deps.applications.readAll().then((records) => {
      const openings = new Map<string, Set<string>>();
      for (const record of records) {
        if (record.portal === portal.id) addOpening(openings, record.job.id, jobGroupKey(portal.id, record.job.title, record.job.company));
      }
      return openings;
    }));

  /**
   * The newest score made from the run's resume text for each opening (core/job-group) of this site, found by joining the
   * scores with the jobs they were made for: this site's records in the ledger, and the company-site jobs the run met. Any
   * posting's score stands for its opening, as one posting stands for it in the reads and the opens. Without the scores
   * (AI_MATCH_COMPANY_SITE_JOBS leaves the site out) there are none, and the ledger is not read.
   */
  const openingScores = async (): Promise<Map<string, { score: number; at: string }>> => {
    const scores = new Map<string, { score: number; at: string }>();
    if (!deps.freshMatches) return scores;
    const openingsOf = await readLedgerOpenings();
    for (const [key, job] of companySiteJobs) addOpening(openingsOf, job.id, key);
    const prefix = `${portal.id}:`;
    for (const [id, line] of deps.freshMatches()) {
      if (!id.startsWith(prefix)) continue;
      for (const key of openingsOf.get(id.slice(prefix.length)) ?? []) {
        const newest = scores.get(key);
        if (newest === undefined || line.at > newest.at) scores.set(key, { score: line.score, at: line.at });
      }
    }
    return scores;
  };

  /**
   * Scores the company-site jobs met in this run (AI_MATCH_COMPANY_SITE_JOBS; spec 2026-11-20, section 3.3), after the run's
   * last job so that applications get the time and the AI's quota first, and before the opens, whose press then goes by the
   * score. One posting is read per opening, the newest postings first and undated ones last. An opening any of whose postings
   * has a score from the run's resume text is not read again, nor one the owner marked applied by hand, nor a job the run
   * applied to. Each read waits the site's pause between jobs first, and presses nothing on the page. A scored job is
   * recorded as skipped (`external_apply`) with its score and the job as its page described it. Every description read, scored
   * or not, has its links and addresses kept, as every description a run reads does. The reads stop once the run's
   * company-site scores are used up or no AI provider can make one, on Ctrl+C or the caller's stop, on a page only the owner
   * can deal with, and after three jobs in a row that could not be read or scored. They count toward no cap, no failure count,
   * no skipped count, and no stop of the run; a Ctrl+C is recorded once they are over, as theirs, and the caller's stop is left
   * for the opens to record. One line
   * counts them. A FatalPortalError is logged and thrown, so the run ends with it as it would mid-run. A dry run scores as a
   * live one does: reading a page and asking the AI apply to nothing. The ledger is read only when some opening may be due.
   */
  const scoreCompanySiteJobs = async (applied: ReadonlySet<string>): Promise<void> => {
    const score = deps.scoreCompanySite;
    const read = portal.readCompanySiteJob?.bind(portal);
    if (!score || !read) return;
    const candidates = [...companySiteJobs].filter(([key, job]) => !handOpenings.has(key) && !discardedOpenings.has(key) && !applied.has(job.id));
    if (candidates.length === 0) return;
    const scores = await openingScores();
    const postedTime = (job: JobRef): number | undefined => {
      const at = job.postedAt === undefined ? Number.NaN : Date.parse(job.postedAt);
      return Number.isNaN(at) ? undefined : at;
    };
    const due = candidates
      .filter(([key]) => !scores.has(key))
      .map(([, job]) => job)
      .sort((a, b) => {
        const [first, second] = [postedTime(a), postedTime(b)];
        if (first === undefined || second === undefined) return (first === undefined ? 1 : 0) - (second === undefined ? 1 : 0);
        return second - first;
      });
    if (due.length === 0) return;
    scoresBegun = true;

    const left = deps.companySiteLeft ?? (() => Infinity);
    // Ctrl+C or the caller's stop ends the reads without being recorded here: the run's end records a Ctrl+C as the scores' own
    // once they are over, and the opens record the caller's stop, as they do for one asked for just after the run's last job.
    const stopAsked = (): boolean => deps.shouldStop?.() === true || deps.stopReason?.() !== undefined;
    let scored = 0;
    let notScored = 0;
    let notScoredInARow = 0;
    try {
      for (const job of due) {
        if (left() <= 0 || stopAsked()) break;
        await wait(randomDelayMs(site.minDelayMs, site.maxDelayMs));
        if (stopAsked()) break;

        const startedAt = now().toISOString();
        let page: CompanySiteRead;
        try {
          page = await read(job, { runId, ...(deps.shouldStop ? { shouldStop: deps.shouldStop } : {}) });
        } catch (err) {
          if (err instanceof FatalPortalError) {
            log.error(`run ${runId}: no more company-site jobs are scored, and the run ends: ${describeFailure(err)}`);
            throw err;
          }
          page = { job, detail: `unexpected error: ${describeFailure(err)}` };
        }
        // The sites give the description as markup with no text, so the text is made from whichever is there.
        const description = page.description === undefined ? '' : descriptionText(page.description);
        const verdict = description === '' ? undefined : await score({ job: page.job, description, runId });
        const finishedAt = now().toISOString();
        if (verdict !== undefined && verdict.kind !== 'unscored') {
          await deps.applications.append({
            id: `${portal.id}:${page.job.id}`,
            runId,
            portal: portal.id,
            job: page.job,
            status: 'skipped',
            reason: EXTERNAL_APPLY_REASON,
            questionsAsked: 0,
            dryRun: site.dryRun,
            startedAt,
            finishedAt,
            match: verdict.match,
          });
          // The opens read the openings' scores from the same reading of the ledger, this record included.
          if (ledgerOpenings) addOpening(await ledgerOpenings, page.job.id, jobGroupKey(portal.id, page.job.title, page.job.company));
        }
        await keepContacts(page.description, page.job, finishedAt, job.title);
        // The run's company-site scores were used up: this job is not counted against itself, and waits as the rest do.
        if (verdict?.kind === 'unscored' && verdict.reason === COMPANY_SITE_LIMIT_REASON) break;
        const why = verdict === undefined ? (page.detail ?? 'no description was read') : verdict.kind === 'unscored' ? verdict.reason : undefined;
        if (why === undefined) {
          scored += 1;
          notScoredInARow = 0;
        } else {
          notScored += 1;
          notScoredInARow += 1;
          log.debug(`company-site job ${job.id} is not scored: ${why}`);
        }
        if (page.stop) {
          log.warn(`${siteName}: ${page.detail ?? `${siteName} needs you`}, so no more company-site jobs are scored in this run`);
          break;
        }
        if (why !== undefined && notScoredInARow >= UNSCORED_COMPANY_SITE_JOBS_IN_A_ROW_TO_STOP) {
          log.warn(
            `${siteName}: ${notScoredInARow} company-site jobs in a row gave no description or no score (last: ${describeFailure(why)}); ` +
              `the page may have changed, or the AI gives no usable reply, so no more company-site jobs are scored in this run`,
          );
          break;
        }
      }
    } finally {
      const waiting = due.length - scored - notScored;
      log.info(
        `company-site jobs on ${siteName}: scored ${scored}, ${notScored} could not be read or scored, ${waiting} ${waiting === 1 ? 'waits' : 'wait'} for a later run`,
      );
    }
  };

  /**
   * Opens the company-site jobs met in this run on their own site (spec 2026-11-08, section 2.4), after the run's last job so
   * that applications come first. Each kept job is opened unless its opening is settled (an open of any of its postings, in an
   * earlier run, came out `marked`, `opened`, or `already_applied`; this run keeps one posting per opening), the owner marked
   * any posting of the opening applied by hand, or the job was applied to (or left with an unknown outcome). Nothing is opened
   * in a dry run (one line says how many would be), for a site OPEN_COMPANY_SITE_JOBS leaves out, or by a portal that cannot.
   * With the site listed in AI_MATCH_COMPANY_SITE_JOBS, only an opening whose newest score from the run's resume text reaches
   * AI_MATCH_MIN_SCORE is opened (spec 2026-11-20, section 3.4), and one line counts the others: on Naukri each open the site
   * takes is one of the day's applications, kept so for jobs that fit.
   * Each open waits the site's pause between jobs first; the opens stop at the day's limit (a `marked` open counts toward it),
   * on Ctrl+C or the caller's stop, and on an open that asks them to. They count toward no cap and no failure count. Every open
   * is recorded and logged on one line, and one line counts them by result. A FatalPortalError is logged and thrown, so the run
   * ends with it as it would mid-run.
   */
  const openCompanySiteJobs = async (applied: ReadonlySet<string>, earlierOpens: readonly CompanySiteOpen[]): Promise<void> => {
    const store = deps.companySites;
    const open = portal.openCompanySite?.bind(portal);
    if (!store || !open) return;
    if (!config.run.openCompanySiteJobs.includes(portal.id)) {
      if (companySiteJobs.size > 0) log.debug(`company-site jobs are not opened on ${siteName}: OPEN_COMPANY_SITE_JOBS leaves it out`);
      return;
    }
    if (excludedFromOpens > 0) {
      log.info(`${excludedFromOpens} company-site posting${excludedFromOpens === 1 ? ' is' : 's are'} not opened on ${siteName}: your exclusions leave ${excludedFromOpens === 1 ? 'it' : 'them'} out`);
    }
    const settled = new Set(earlierOpens.filter((earlier) => SETTLED_RESULTS.has(earlier.result)).map((earlier) => earlier.groupKey));
    let due = [...companySiteJobs].filter(([key, job]) => !settled.has(key) && !handOpenings.has(key) && !discardedOpenings.has(key) && !applied.has(job.id));
    const jobs = (count: number): string => `${count} company-site job${count === 1 ? '' : 's'}`;
    const minScore = deps.companySiteMinScore;
    if (minScore !== undefined && due.length > 0) {
      // A score from an earlier resume text is not among them, so it opens nothing, as no score does. Scores that cannot be found
      // open nothing either: an unknown score never means every press.
      let scores: Map<string, { score: number; at: string }>;
      try {
        scores = await openingScores();
      } catch (err) {
        if (err instanceof FatalPortalError) throw err;
        log.warn(`the company-site jobs' scores could not be read (${describeFailure(err)}), so none is opened on ${siteName} in this run`);
        return;
      }
      let below = 0;
      let unscored = 0;
      due = due.filter(([key]) => {
        const newest = scores.get(key);
        if (newest !== undefined && newest.score >= minScore) return true;
        if (newest === undefined) unscored += 1;
        else below += 1;
        return false;
      });
      const notOpened = below + unscored;
      if (notOpened > 0) {
        log.info(
          `${jobs(notOpened)} ${notOpened === 1 ? 'is' : 'are'} not opened on ${siteName}: ${below} scored below ${minScore}, ${unscored} ${unscored === 1 ? 'has' : 'have'} no score yet`,
        );
      }
    }
    if (site.dryRun) {
      log.info(`dry run: would open ${jobs(due.length)} on ${siteName} (OPEN_COMPANY_SITE_JOBS)`);
      return;
    }
    if (due.length === 0) return;

    const counts = new Map<CompanySiteResult, number>();
    // Set once the first open is under way: from then on one line closes the opens, however they end.
    let started = false;
    let stopped: string | undefined;
    let failedInARow = 0;
    let atCompanyLimit = 0;
    const stopAsked = (): boolean => {
      if (deps.shouldStop?.()) {
        stopped = 'interrupted';
        recordInterrupt('opens');
        return true;
      }
      if (!stoppedByCaller()) return false;
      stopped = summary.stoppedBecause;
      return true;
    };
    try {
      for (const [index, [groupKey, job]] of due.entries()) {
        if (madeToday() >= dailyCap) {
          stopped = `${siteName} daily limit of ${dailyCap} reached`;
          log.info(
            `${stopped} (${madeToday()} made today, India time): the ${jobs(due.length - index)} left are not opened in this run; a later run opens them if its search meets them again`,
          );
          break;
        }
        // On Naukri an open the site takes is an application to that company, so the company limit holds for opens too.
        if ((perCompany.get(companyKey(job.company)) ?? 0) >= companyCap) {
          atCompanyLimit += 1;
          log.debug(`company-site job ${job.id} is not opened: ${job.company} is at MAX_APPLICATIONS_PER_COMPANY (${companyCap})`);
          continue;
        }
        if (stopAsked()) break;
        if (!started) log.info(`opening ${jobs(due.length)} on ${siteName}, one per opening (OPEN_COMPANY_SITE_JOBS)`);
        started = true;
        await wait(randomDelayMs(site.minDelayMs, site.maxDelayMs));
        if (stopAsked()) break;

        let outcome: CompanySiteOutcome;
        try {
          outcome = await open(job, { runId, ...(deps.shouldStop ? { shouldStop: deps.shouldStop } : {}) });
        } catch (err) {
          if (err instanceof FatalPortalError) {
            stopped = describeFailure(err);
            log.error(`run ${runId}: no more company-site jobs are opened, and the run ends: ${stopped}`);
            throw err;
          }
          outcome = { result: 'failed', detail: `unexpected error: ${describeFailure(err)}` };
        }
        const at = now().toISOString();
        await store.append({
          applicationId: `${portal.id}:${job.id}`,
          portal: portal.id,
          jobId: job.id,
          groupKey,
          result: outcome.result,
          ...(outcome.detail ? { detail: outcome.detail } : {}),
          ...(outcome.companyUrl ? { companyUrl: outcome.companyUrl } : {}),
          runId,
          at,
        });
        counts.set(outcome.result, (counts.get(outcome.result) ?? 0) + 1);
        // The site took the open as an application (Naukri does), so it counts toward the day's limit and the company's.
        if (outcome.result === 'marked') {
          const day = indiaDay(at);
          perDay.set(day, (perDay.get(day) ?? 0) + 1);
          perCompany.set(companyKey(job.company), (perCompany.get(companyKey(job.company)) ?? 0) + 1);
        }
        log.info(`company site ${outcome.result}: ${job.title} at ${job.company} (${job.id})${outcome.detail ? ` (${outcome.detail})` : ''}`);
        if (outcome.stopOpens) {
          stopped = outcome.detail ?? `${siteName} needs you`;
          log.warn(`${siteName}: ${stopped}, so no more company-site jobs are opened in this run`);
          break;
        }
        // A changed page shows no button, or opens nothing, on every job. A press that opened the company's page shows the page
        // works, whatever the site then made of that one job (Naukri not listing it, say), so it does not count.
        const pageTrouble = (outcome.result === 'failed' || outcome.result === 'no_button') && outcome.companyUrl === undefined;
        failedInARow = pageTrouble ? failedInARow + 1 : 0;
        if (failedInARow >= OPEN_FAILURES_IN_A_ROW_TO_STOP) {
          stopped = `${failedInARow} company-site opens in a row found no button or failed; ${siteName}'s page may have changed`;
          log.warn(`${siteName}: ${stopped}, so no more company-site jobs are opened in this run`);
          break;
        }
      }
    } finally {
      if (atCompanyLimit > 0) {
        log.info(`${atCompanyLimit} company-site job${atCompanyLimit === 1 ? ' is' : 's are'} not opened on ${siteName}: ${atCompanyLimit === 1 ? 'its company is' : 'their companies are'} at MAX_APPLICATIONS_PER_COMPANY (${companyCap})`);
      }
      if (started) {
        const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
        log.info(`run ${runId}: company-site opens on ${siteName}: ${total} (${openCounts(counts)})${stopped ? `, stopped: ${stopped}` : ''}`);
      }
    }
  };

  await recordRunEvent(deps, runEvent(config, portal.id, runId, 'started', now()));
  const heartbeat = startHeartbeat({ path: deps.runStatePath, runId, now, log });
  // When the run's own work ended (its jobs, then the company-site scores and opens), so its length does not include the step
  // after it.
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
    // With the low-match pre-skip on and the press going by the score, the ledger is read whole here in place of its recorded ids
    // alone, and the reading serves the openings applied by hand below too, so no read is added: the jobs whose newest record is
    // a company-site skip are passed over by the pre-skip (see knownLowMatch). Otherwise only the recorded ids are read.
    const startRecords = deps.knownLowMatch !== undefined && deps.companySiteMinScore !== undefined ? await deps.applications.readAll() : undefined;
    // Jobs the ledger already has a record of: a company-site job the search leaves out is recorded the first time only.
    const recorded =
      startRecords === undefined
        ? await deps.applications.recordedIds(portal.id)
        : new Set(startRecords.filter((record) => record.portal === portal.id).map((record) => record.job.id));
    // Kept up to date as the run writes records, so the pre-skip always goes by a job's newest one.
    const companySiteSkips = startRecords === undefined ? undefined : companySiteSkipIds(startRecords, portal.id);
    for (const [company, count] of await deps.applications.appliedCountsByCompany(portal.id)) perCompany.set(company, count);
    for (const [day, count] of await deps.applications.appliedCountsByDay(portal.id, indiaDay)) perDay.set(day, count);
    // This site's company-site opens so far. Those the site took as applications (`marked`: Naukri counts each toward its 50 a
    // day) count toward the daily limit as applications do; the rest say which openings need no open again.
    const earlierOpens = ((await deps.companySites?.readAll()) ?? []).filter((earlier) => earlier.portal === portal.id);
    let markedToday = 0;
    for (const earlier of earlierOpens) {
      if (earlier.result !== 'marked') continue;
      const day = indiaDay(earlier.at);
      perDay.set(day, (perDay.get(day) ?? 0) + 1);
      if (day === indiaDay(now().toISOString())) markedToday += 1;
    }
    // The ledger is read whole only when needed: for the openings the owner marked applied by hand, and for the company of each
    // `marked` open, which counts toward MAX_APPLICATIONS_PER_COMPANY as an application to that company does.
    const markedOpens = earlierOpens.filter((earlier) => earlier.result === 'marked');
    const handIds = deps.appliedByHand ?? new Set<string>();
    const discardedIds = deps.discarded ?? new Set<string>();
    if (handIds.size > 0 || discardedIds.size > 0 || markedOpens.length > 0) {
      const records = startRecords ?? (await deps.applications.readAll());
      handOpenings = openingsAppliedByHand(records, portal.id, handIds);
      discardedOpenings = openingsDiscarded(records, portal.id, discardedIds);
      const companyOf = new Map<string, string>();
      for (const record of records) if (record.portal === portal.id) companyOf.set(record.job.id, record.job.company);
      for (const earlier of markedOpens) {
        const company = companyOf.get(earlier.jobId);
        if (company !== undefined) perCompany.set(companyKey(company), (perCompany.get(companyKey(company)) ?? 0) + 1);
      }
    }
    log.info(
      `run ${runId}: ${siteName}, ${site.dryRun ? 'DRY RUN' : 'live'}, cap ${cap}, daily limit ${dailyCap} with ${madeToday()} made today${markedToday > 0 ? ` (${markedToday} of them company-site jobs opened)` : ''}, ${applied.size} jobs already applied or left with an unknown outcome${byHand > 0 ? ` (${byHand} of them applied by you by hand)` : ''}`,
    );
    let leftOutRecorded = 0;
    // Reposts of openings the owner marked applied by hand, passed over unrecorded: counted on one line at the end.
    let repostsOfHandApplied = 0;
    // Postings passed over because the owner discarded the job or its opening: counted on one line at the end.
    let discardedPassedOver = 0;
    // The company-site jobs the search left out, recorded once each as skipped, so the Skipped page lists them with their link.
    // They are not counted as skipped in the run's numbers: those count them as left out, as before. Each, recorded now or in an
    // earlier run, is kept to be opened on its site once the run's jobs are done.
    const recordLeftOut = async (): Promise<void> => {
      for (const job of portal.takeLeftOut?.() ?? []) {
        keepCompanySiteJob(job);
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
        companySiteSkips?.add(job.id);
        leftOutRecorded += 1;
      }
    };
    await portal.ensureLoggedIn();
    for await (const job of portal.search(site.filters)) {
      await recordLeftOut();
      if (atLimit()) break;
      if (deps.shouldStop?.()) {
        summary.stoppedBecause = 'interrupted';
        break;
      }
      if (stoppedByCaller()) break;
      if (applied.has(job.id)) {
        log.debug(`skip ${job.id}: applied, or left with an unknown outcome, in an earlier run`);
        continue;
      }
      // A job the owner discarded, or a posting of an opening they discarded: passed over with no record, as a by-hand opening
      // is, so a repost never becomes a pending row of its own and a put back leaves nothing behind.
      if (discardedIds.has(job.id) || discardedOpenings.has(jobGroupKey(portal.id, job.title, job.company))) {
        discardedPassedOver += 1;
        log.debug(`skip ${job.id}: discarded by you, or a posting of an opening discarded by you`);
        continue;
      }
      // A repost of an opening the owner marked applied on the Skipped page, which shows the opening as one row.
      if (handOpenings.has(jobGroupKey(portal.id, job.title, job.company))) {
        repostsOfHandApplied += 1;
        log.debug(`skip ${job.id}: a posting of the same opening is marked applied by you`);
        continue;
      }

      const jobCompany = companyKey(job.company);
      const excluded =
        exclusionReason(job, site.excludeTitleKeywords, site.excludeCompanies, site.requireTitleKeywords) ??
        ((perCompany.get(jobCompany) ?? 0) >= companyCap ? `company_cap:${companyCap}` : undefined);
      // A job whose stored score is below AI_MATCH_MIN_SCORE is skipped as low_match before its page, as an excluded job is. One
      // whose newest record is a company-site skip goes on to its page instead, where it either stays a company-site skip with
      // its stored score, which the press, going by the score, leaves, or, when it can now be applied to on the site, is skipped
      // as low_match by the applications' own gate on the same stored score, with no application and no request.
      const lowMatch = excluded === undefined && companySiteSkips?.has(job.id) !== true ? deps.knownLowMatch?.(job) : undefined;
      const skipReason = excluded ?? (lowMatch && lowMatchReason(lowMatch.score));
      const startedAt = now().toISOString();
      let outcome: ApplyOutcome;
      if (skipReason) {
        outcome = { status: 'skipped', reason: skipReason, qa: [] };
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
      // The score the gate gave the job, the stored one it was skipped on before its page, or, for an outcome the portal built
      // without it (after a lost session, say), the job's stored score.
      const match = outcome.match ?? lowMatch ?? deps.knownMatch?.(job);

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
        match,
      };
      await deps.applications.append(record);
      recorded.add(job.id);
      if (companySiteSkips !== undefined) {
        if (record.status === 'skipped' && reasonKey(record.reason) === EXTERNAL_APPLY_REASON) companySiteSkips.add(job.id);
        else companySiteSkips.delete(job.id);
      }
      // A job whose page sends the applicant to the company's own site is opened there once the run's jobs are done, as a job
      // the search left out is.
      if (outcome.status === 'skipped' && outcome.reason === EXTERNAL_APPLY_REASON) keepCompanySiteJob(outcome.job ?? job);
      for (const pair of outcome.qa) {
        const { question, answer } = pair;
        await deps.qaStore.append({ applicationId, runId, question, answer, at: finishedAt, ...(pair.rejected ? { rejected: true } : {}) });
        if (pair.rejected) deps.onRejectedAnswer?.(question);
      }
      await keepContacts(outcome.description, outcome.job ?? job, finishedAt, job.title);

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
        perCompany.set(jobCompany, (perCompany.get(jobCompany) ?? 0) + 1);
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

      // A job the gate could not score adds to its own count, which the failure and refusal counts never see. A job the portal
      // took up that carries a match (its outcome's own, or the job's stored score), or the site's low_match skip, resets it. A
      // job the runner skipped before its page (on a stored score, or excluded) leaves it, as any other skip does.
      if (outcome.status === 'skipped' && reasonKey(outcome.reason) === MATCH_UNSCORED_REASON) {
        unscoredInARow += 1;
      } else if (!skipReason && (match !== undefined || (outcome.status === 'skipped' && reasonKey(outcome.reason) === LOW_MATCH_REASON))) {
        unscoredInARow = 0;
      }
      // A Ctrl+C or the caller's stop, already pending, ends the run below with its own reason, which says more than this one.
      if (unscoredInARow >= UNSCORED_IN_A_ROW_TO_STOP && !(deps.shouldStop?.() || deps.stopReason?.() !== undefined)) {
        // The cause after the reason's colon, cut to one clean line as the failures' stop cuts its reason.
        const reason = outcome.reason ?? '';
        const last = describeFailure(reason.slice(reason.indexOf(':') + 1)) || 'no reason given';
        summary.stoppedBecause = `${unscoredInARow} jobs in a row could not be scored (last: ${last}): the site's description may have moved, or the AI gives no usable reply`;
        log.error(`run ${runId}: ${summary.stoppedBecause}`);
        break;
      }

      if (outcome.stopRequested) {
        summary.stoppedBecause = outcome.stopReason ?? 'stopped by user';
        break;
      }
      if (atLimit()) break;
      if (deps.shouldStop?.()) {
        summary.stoppedBecause = 'interrupted';
        break;
      }
      if (stoppedByCaller()) break;
      if (!skipReason) await wait(randomDelayMs(site.minDelayMs, site.maxDelayMs));
    }
    await recordLeftOut();
    if (leftOutRecorded > 0) {
      const jobs = leftOutRecorded === 1 ? 'job that applies' : 'jobs that apply';
      log.info(`recorded ${leftOutRecorded} new ${jobs} on the company site, for the dashboard's Skipped page`);
    }
    if (discardedPassedOver > 0) {
      log.info(`${discardedPassedOver} ${discardedPassedOver === 1 ? 'posting was' : 'postings were'} passed over: you discarded the job, or its opening (title and company), on the Skipped page`);
    }
    if (repostsOfHandApplied > 0) {
      const postings = repostsOfHandApplied === 1 ? 'posting was' : 'postings were';
      log.info(`${repostsOfHandApplied} ${postings} passed over: a posting of the same opening (title and company) is marked applied by you on the Skipped page`);
    }
    // Only once the run has run its course (the search ran out, or the run's cap or the day's limit was reached): never after
    // Ctrl+C, a stop request, the caller's stop, refusals or failures in a row, or a dry run that submitted. The company-site
    // jobs are scored first, so that their opens can go by the score; the scores never set why the run stopped.
    summary.completed = summary.stoppedBecause === undefined || endedAtLimit;
    if (summary.completed) {
      // The scores are an extra the run's applications never wait on: an error in them (a ledger that cannot be read or written,
      // say) is one warning, and the run goes on to its opens. A FatalPortalError ends the run, as it would mid-run.
      try {
        await scoreCompanySiteJobs(applied);
      } catch (err) {
        if (err instanceof FatalPortalError) throw err;
        log.warn(`company-site jobs could not be scored in this run (${describeFailure(err)})`);
      }
      // A Ctrl+C during the scores, which take minutes, is the run's stop as one during its jobs is, and says the scores were cut
      // short: recorded before the opens, which then open nothing and leave it as it is.
      if (scoresBegun && deps.shouldStop?.()) recordInterrupt('scores');
      await openCompanySiteJobs(applied, earlierOpens);
      // A Ctrl+C that came before the scores had anything to read, or after them, is recorded as the opens record one: they record
      // one they meet, and one they never reach (a dry run, or nothing left to press) is recorded here.
      if (deps.scoreCompanySite && portal.readCompanySiteJob && deps.shouldStop?.() && !interruptRecorded) recordInterrupt('opens');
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
        // An error ends the run whatever the loop's own end was: one met during the company-site opens comes after the loop
        // stopped at its cap, say, and the line must name the error.
        stoppedBecause: failure ?? summary.stoppedBecause,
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
