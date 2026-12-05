import { extractJson } from '../ai/parse-answer';
import { buildCorrection, type CandidateProfile } from '../ai/prompt';
import type { ProviderSnapshot } from '../ai/provider-chain';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../ai/types';
import type { ChainLike, UsageLabel } from '../answering/ai-answerer';
import { redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import type { JobMatch, JobRef } from '../core/types';

/** The most of a description a match request carries (spec section 3): the free providers count tokens per minute. */
export const MAX_DESCRIPTION_CHARS = 6000;
/** The most of the AI's one-line summary that is kept. */
export const MAX_SUMMARY_CHARS = 300;
/** The most requirements kept in each of the met and missing lists. */
export const MAX_LIST_ITEMS = 5;
/** The most of each met or missing requirement that is kept. */
export const MAX_ITEM_CHARS = 120;
/** How long the matcher waits for the soonest provider cooldown before giving the job up as unscored. */
export const MAX_COOLDOWN_WAIT_MS = 90_000;
/** The longest single sleep while a cooldown is waited out, so a stop asked for (Ctrl+C) ends the wait within a second. */
const WAIT_SLICE_MS = 1000;
/** The most of a raw reply that goes into the debug log. */
const MAX_REPLY_SHOWN = 600;

/** What a job is scored from: the job as its page gave it, its description, and the run it is scored in. */
export interface MatchRequest {
  /** The job, with what its page said that bears on fit (the experience asked, the key skills, the role, industry, and area). */
  job: JobRef;
  /** The job's description as plain text. Contact details are taken out before it is sent anywhere. */
  description: string;
  /** The fewest years of experience the site says the job asks, when it says (Wellfound's `yearsExperienceMin`). */
  minYears?: number;
  /** The run the job is scored in, for the stored score. */
  runId: string;
  /** True when the job is applied to on the company's own site and is scored only to be listed (the AI usage log tells these apart). */
  companySite?: boolean;
}

/** What the gate makes of a job: apply (its score reaches the threshold), skip (it does not), or unscored, with why. */
export type MatchVerdict =
  | { kind: 'apply'; match: JobMatch }
  | { kind: 'skip'; match: JobMatch }
  | { kind: 'unscored'; reason: string };

/** Gives the verdict for one job, before anything on its page is clicked or filled (AI_MATCH_JOBS). */
export type MatchJob = (request: MatchRequest) => Promise<MatchVerdict>;

/** The provider chain as the matcher uses it: its requests, and each provider's cooldown for the wait when none is free. */
export interface MatchChain extends ChainLike {
  snapshot(): ProviderSnapshot[];
}

export type ParsedMatch =
  | { ok: true; score: number; summary: string; met: string[]; gaps: string[] }
  | { ok: false; problem: string };

/**
 * A score made (`scored`), two invalid replies or a correction that failed (`invalid`, naming the provider asked), or no
 * provider able to take the request even after the wait for the soonest cooldown (`unavailable`, with the chain's reasons).
 */
export type ScoreOutcome =
  | { kind: 'scored'; match: JobMatch }
  | { kind: 'invalid'; provider: string }
  | { kind: 'unavailable'; reason: string };

const MATCH_SYSTEM_PROMPT = [
  "You judge how well a candidate's resume fits one job description, for deciding whether the candidate should apply.",
  'Use only the candidate resume and the job description given to you.',
  'Judge the role, the core skills, the years of experience, the domain, and the required qualifications.',
  "Ignore location, salary, notice period, and the company's own preferences.",
  'Never invent anything about the candidate.',
  'Score on this rubric:',
  '85 to 100: the resume meets every must-have (role, core skills, years) and most of the nice-to-haves.',
  '70 to 84: the must-haves are met with small gaps.',
  '50 to 69: the right role and several core skills, but one must-have is missing: the years asked, a core skill, or a required qualification.',
  '30 to 49: the same field but a different role or stack.',
  '0 to 29: a different field.',
  'A stated minimum of years the candidate does not reach is a missing must-have, not a small gap.',
  'Reply with one JSON object and nothing else:',
  '{"score": <whole number 0 to 100>, "met": [<up to 5 short requirements the resume meets>], "gaps": [<up to 5 short requirements it does not>], "summary": "<one sentence>"}',
].join('\n');

/** A text on one line: every run of whitespace, line breaks included, made one space. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The job as the prompt and the log name it, without any contact detail a title or company name might hold. */
const jobName = (job: Pick<JobRef, 'title' | 'company'>): string => redactContacts(`${job.title} at ${job.company}`);

/** A raw reply on one line, cut to MAX_REPLY_SHOWN characters, for the debug log. */
function shortReply(text: string): string {
  const squashed = oneLine(text);
  return squashed.length > MAX_REPLY_SHOWN ? `${squashed.slice(0, MAX_REPLY_SHOWN - 1)}…` : squashed;
}

/**
 * The part of the request after the candidate text: the job, one line for each thing its page said that bears on fit, and
 * its description, contact details replaced and cut to MAX_DESCRIPTION_CHARS. It is also what the debug log shows of the
 * prompt, so the candidate text never reaches the log.
 */
function jobPart({ job, description, minYears }: Pick<MatchRequest, 'job' | 'description' | 'minYears'>): string[] {
  const facts: Array<[string, string | number | undefined]> = [
    ['Experience asked', job.experienceText ?? job.experience],
    ['Minimum years', minYears],
    ['Key skills', job.skills === undefined ? undefined : [...job.skills.preferred, ...job.skills.other].join(', ')],
    ['Role', job.role],
    ['Industry', job.industry],
    ['Functional area', job.functionalArea],
  ];
  const lines = facts
    .map(([label, value]) => [label, value === undefined ? '' : oneLine(String(value))] as const)
    .filter(([, value]) => value !== '')
    .map(([label, value]) => redactContacts(`${label}: ${value}`));
  return [
    `Job: ${jobName(job)}`,
    ...lines,
    '',
    'Job description:',
    redactContacts(description).slice(0, MAX_DESCRIPTION_CHARS).trim() || '(none given)',
  ];
}

/** The request that scores one job: the rubric as the system prompt, and the candidate text with the job's part under it. */
export function matchMessages(candidate: CandidateProfile, request: Pick<MatchRequest, 'job' | 'description' | 'minYears'>): ChatMessage[] {
  const user = [candidate.label, candidate.text.trim(), '', ...jobPart(request)].join('\n');
  return [
    { role: 'system', content: MATCH_SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/** The string items of a reply's list, each on one line, contact details replaced, and cut, at most MAX_LIST_ITEMS of them. */
function listItems(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => redactContacts(oneLine(item)).slice(0, MAX_ITEM_CHARS).trim())
    .filter((item) => item !== '')
    .slice(0, MAX_LIST_ITEMS);
}

/**
 * A reply read as a score (spec section 3), or the problem with it, for the correction. The score is a number, or a string of
 * digits, from 0 to 100, rounded to a whole number; the summary is required; `met` and `gaps` are optional lists of strings;
 * anything else in the object is ignored. Every text kept is on one line with contact details replaced, and cut.
 */
export function parseMatchReply(raw: string): ParsedMatch {
  const data = extractJson(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, problem: 'reply is not a JSON object' };
  const obj = data as Record<string, unknown>;
  const score = typeof obj.score === 'string' && /^\d+$/.test(obj.score.trim()) ? Number(obj.score) : obj.score;
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
    return { ok: false, problem: 'score must be a number from 0 to 100' };
  }
  const summary = typeof obj.summary === 'string' ? oneLine(obj.summary) : '';
  if (summary === '') return { ok: false, problem: 'summary must be a non-empty string' };
  return {
    ok: true,
    score: Math.round(score),
    summary: redactContacts(summary).slice(0, MAX_SUMMARY_CHARS).trim(),
    met: listItems(obj.met),
    gaps: listItems(obj.gaps),
  };
}

/**
 * How long until the soonest provider that is not disabled comes out of its cooldown, in milliseconds; undefined when no such
 * provider is cooling down (each is disabled, or free and failing for another reason).
 */
export function soonestCooldownMs(snapshot: ProviderSnapshot[], now: Date): number | undefined {
  let soonest: number | undefined;
  for (const provider of snapshot) {
    if (provider.disabled !== null || provider.cooldownUntil === null) continue;
    const left = new Date(provider.cooldownUntil).getTime() - now.getTime();
    if (!Number.isFinite(left) || left <= 0) continue;
    soonest = soonest === undefined ? left : Math.min(soonest, left);
  }
  return soonest;
}

/**
 * Scores how well the candidate's resume fits a job's description (spec section 3): one request; an invalid reply is asked
 * for once more from the same provider with the problem named. When every provider is cooling down and the soonest is back
 * within MAX_COOLDOWN_WAIT_MS, it waits for it (cut short by a stop asked for) and tries once more. The candidate text is
 * never logged.
 */
export class JobMatcher {
  private readonly log?: Logger;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;
  private readonly shouldStop?: () => boolean;

  constructor(
    private readonly chain: MatchChain,
    private readonly candidate: CandidateProfile,
    options?: { log?: Logger; sleep?: (ms: number) => Promise<void>; now?: () => Date; shouldStop?: () => boolean },
  ) {
    this.log = options?.log;
    this.sleep = options?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options?.now ?? (() => new Date());
    this.shouldStop = options?.shouldStop;
  }

  async score(request: Pick<MatchRequest, 'job' | 'description' | 'minYears' | 'companySite'>): Promise<ScoreOutcome> {
    const messages = matchMessages(this.candidate, request);
    this.log?.debug(`match: prompt for the job (after the system prompt and the resume):\n${jobPart(request).join('\n')}`);
    const usage: UsageLabel = { purpose: request.companySite === true ? 'company_site_match' : 'match', about: `${request.job.portal}:${request.job.id}` };
    let first: ChatResult;
    try {
      first = await this.firstReply(messages, usage);
    } catch (err) {
      if (err instanceof AllProvidersExhausted) {
        this.log?.debug(`match: no AI provider could score ${jobName(request.job)} (${err.message})`);
        return { kind: 'unavailable', reason: err.message };
      }
      throw err;
    }
    this.log?.debug(`match: ${first.provider} (${first.model}) replied: ${shortReply(first.text)}`);

    let reply = first;
    let parsed = parseMatchReply(first.text);
    if (!parsed.ok) {
      this.log?.debug(`match: ${first.provider} gave an invalid reply (${parsed.problem}), asking it to correct`);
      try {
        reply = await this.chain.completeWith(first.provider, [...messages, ...buildCorrection(first.text, parsed.problem)], { ...usage, correction: true });
      } catch (err) {
        this.log?.debug(`match: ${first.provider} could not correct it (${describeFailure(err)})`);
        return { kind: 'invalid', provider: first.provider };
      }
      this.log?.debug(`match: ${reply.provider} (${reply.model}) replied to the correction: ${shortReply(reply.text)}`);
      parsed = parseMatchReply(reply.text);
      if (!parsed.ok) {
        this.log?.debug(`match: ${first.provider} correction was still invalid (${parsed.problem})`);
        return { kind: 'invalid', provider: first.provider };
      }
    }
    const { score, summary, met, gaps } = parsed;
    return { kind: 'scored', match: { score, summary, met, gaps, provider: reply.provider, model: reply.model } };
  }

  /**
   * The first reply. When every provider is unavailable and the soonest cooldown ends within MAX_COOLDOWN_WAIT_MS, that wait
   * is made and the request tried once more; otherwise, or when the wait is cut short, the chain's AllProvidersExhausted is
   * thrown on.
   */
  private async firstReply(messages: ChatMessage[], usage: UsageLabel): Promise<ChatResult> {
    try {
      return await this.chain.complete(messages, usage);
    } catch (err) {
      if (!(err instanceof AllProvidersExhausted)) throw err;
      const left = soonestCooldownMs(this.chain.snapshot(), this.now());
      if (left === undefined || left > MAX_COOLDOWN_WAIT_MS) throw err;
      // One slice past the cooldown's end: a timer can fire a millisecond early, and a retry made before a provider's
      // cooldownUntil finds it still cooling down.
      const waitMs = left + WAIT_SLICE_MS;
      this.log?.info(
        `match: the AI providers are cooling down or disabled, so the matcher waits ${Math.ceil(waitMs / 1000)} s for the first to be back`,
      );
      if (!(await this.waitOut(waitMs))) throw err;
      return await this.chain.complete(messages, usage);
    }
  }

  /** Sleeps `ms` in slices of at most WAIT_SLICE_MS; false when a stop is asked for, which ends the wait after that slice. */
  private async waitOut(ms: number): Promise<boolean> {
    for (let left = ms; left > 0; left -= WAIT_SLICE_MS) {
      await this.sleep(Math.min(WAIT_SLICE_MS, left));
      if (this.shouldStop?.()) return false;
    }
    return true;
  }
}
