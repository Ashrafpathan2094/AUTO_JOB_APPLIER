import { extractJson } from '../ai/parse-answer';
import { buildCorrection, type CandidateProfile } from '../ai/prompt';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../ai/types';
import type { UsageLabel } from '../answering/ai-answerer';
import { redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import { plainTyped } from '../core/typed-text';
import type { PostOpening, PostVerdict } from '../storage/linkedin-posts-store';
import {
  MAX_COOLDOWN_WAIT_MS,
  MAX_DESCRIPTION_CHARS,
  MAX_ITEM_CHARS,
  MAX_LIST_ITEMS,
  MAX_SUMMARY_CHARS,
  soonestCooldownMs,
  type MatchChain,
} from './job-matcher';

/** The most openings one post is read for. */
const MAX_OPENINGS = 10;
/** The most of a role, company, location, or limit that is kept. */
const MAX_FIELD_CHARS = 200;
/** The most characters of the words a post asks people to write in a comment. */
const MAX_COMMENT_CHARS = 60;
/** The longest single sleep while a cooldown is waited out, so a stop asked for ends the wait within a second. */
const WAIT_SLICE_MS = 1000;

/** What a model writes for a limit when the post sets none, though the prompt says to leave it out. */
const NO_LIMIT = /^(none|n[/]a|na|no limit|not specified|not mentioned|null)$/i;

const WORK_MODES = ['remote', 'hybrid', 'onsite', 'unknown'] as const;
const APPLY_HOWS = ['email', 'link', 'comment', 'message', 'unknown'] as const;

/** What the AI is asked about one post: the post's text with numbered placeholders in place of its addresses and links. */
export interface PostScanRequest {
  text: string;
  emailCount: number;
  linkCount: number;
  /** The post's id; the AI usage log names the call by it (`post <id>`). */
  id?: string;
}

export type ParsedPost =
  | { ok: true; job: false }
  | { ok: true; job: true; openings: Array<Omit<PostOpening, 'fits' | 'why'>> }
  | { ok: false; problem: string };

/**
 * A post read (`scanned`, with the provider and model that answered), two invalid replies or a correction that failed
 * (`invalid`, naming the provider asked), or no provider able to take the request (`unavailable`, with the chain's reasons).
 */
export type PostScanOutcome =
  | { kind: 'scanned'; parsed: Extract<ParsedPost, { ok: true }>; provider: string; model: string }
  | { kind: 'invalid'; provider: string }
  | { kind: 'unavailable'; reason: string };

const POST_SYSTEM_PROMPT = [
  'You are judging one LinkedIn post for a job seeker, from the candidate resume and the post text given to you.',
  'First decide whether the post is a job posting: someone hiring for a role. A post that says "I joined", "open to work", gives advice, or sells a course is not one.',
  'The post text holds no real addresses or links: each email address is shown as [email N], each link as [link N], and a phone number as [phone].',
  'For each opening the post lists, give:',
  '- role: the role hired for.',
  '- company: only if the post names it; otherwise leave it out. Never use the name of the person who wrote the post as the company; the person\'s name is shown as [author].',
  '- location and workMode (remote, hybrid, onsite, or unknown).',
  '- limit: a limit on who may apply that the candidate does not meet, going by the candidate profile: citizenship, a work permit or visa, the country or region the person must live in, or a remote opening open only to people in a country or region the candidate is not in, such as "Remote (US)" or "remote within the EU"; give it in the post\'s own words. Notice period, joining date, years of experience, and skills are never a limit: put them in gaps. Leave limit out when the post states none or the candidate meets it; never write "none" or "n/a".',
  '- emailRef or linkRef: the number N of the [email N] or [link N] placeholder the opening says to apply through; leave it out when none.',
  '- applyHow: email, link, comment, message, or unknown, as the post asks to apply.',
  '- commentText: when applyHow is comment, the exact word or short phrase the post asks people to write in a comment, such as "Interested"; leave it out otherwise.',
  "- score: how well the candidate's resume fits the opening, a whole number 0 to 100.",
  '- summary: one sentence.',
  '- met and gaps: up to 5 short requirements each that the resume meets and does not.',
  'Never invent a company, an address, a link, or a limit.',
  'Judge the role, the core skills, the years of experience, the domain, and the required qualifications.',
  'Ignore location, salary, notice period, and the company\'s own preferences when scoring; report them in their own fields.',
  'Never invent anything about the candidate.',
  'Score on this rubric:',
  '85 to 100: the resume meets every must-have (role, core skills, years) and most of the nice-to-haves.',
  '70 to 84: the must-haves are met with small gaps.',
  '50 to 69: the right role and several core skills, but one must-have is missing: the years asked, a core skill, or a required qualification.',
  '30 to 49: the same field but a different role or stack.',
  '0 to 29: a different field.',
  'A stated minimum of years the candidate does not reach is a missing must-have, not a small gap.',
  'Reply with one JSON object and nothing else:',
  '{"job": false} when the post is not a job posting, otherwise',
  '{"job": true, "openings": [{"role": "...", "company": "...", "location": "...", "workMode": "remote|hybrid|onsite|unknown", "limit": "...", "applyHow": "email|link|comment|message|unknown", "commentText": "...", "emailRef": <N>, "linkRef": <N>, "score": <whole number 0 to 100>, "summary": "<one sentence>", "met": [...], "gaps": [...]}]}',
].join('\n');

/** A text on one line: every run of whitespace, line breaks included, made one space. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** The request that reads one post: the rubric as the system prompt, and the candidate text with the post under it. */
export function postMessages(candidate: CandidateProfile, request: PostScanRequest): ChatMessage[] {
  const user = [
    candidate.label,
    candidate.text.trim(),
    '',
    `The post has ${plural(request.emailCount, 'email address', 'email addresses')} and ${plural(request.linkCount, 'link', 'links')}, shown as [email N] and [link N].`,
    '',
    'Post:',
    request.text.slice(0, MAX_DESCRIPTION_CHARS).trim() || '(none given)',
  ].join('\n');
  return [
    { role: 'system', content: POST_SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/** A text field of an opening: one line, contact details replaced, cut; undefined when absent or empty. */
function textField(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = redactContacts(oneLine(value)).slice(0, max).trim();
  return text === '' ? undefined : text;
}

/** One reference to a placeholder: a whole number from 1 to `count`, absent as undefined, or a problem. */
function readRef(value: unknown, count: number, field: string): { ref?: number; problem?: string } {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > count) {
    return { problem: `${field} must be a whole number from 1 to ${count}, or left out` };
  }
  return { ref: value };
}

/** A list of at most MAX_LIST_ITEMS strings of at most MAX_ITEM_CHARS, absent as undefined, or a problem. */
function readList(value: unknown, field: string): { list?: string[]; problem?: string } {
  if (value === undefined || value === null) return {};
  if (!Array.isArray(value) || value.length > MAX_LIST_ITEMS) {
    return { problem: `${field} must be an array of at most ${MAX_LIST_ITEMS} strings` };
  }
  const list: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length > MAX_ITEM_CHARS) {
      return { problem: `${field} must be an array of at most ${MAX_LIST_ITEMS} strings of at most ${MAX_ITEM_CHARS} characters` };
    }
    const text = redactContacts(oneLine(item)).trim();
    if (text !== '') list.push(text);
  }
  return { list };
}

/** One opening of a reply, or the problem with it, naming the field and which opening it is. */
function readOpening(
  raw: unknown,
  index: number,
  counts: { emailCount: number; linkCount: number },
): { opening: Omit<PostOpening, 'fits' | 'why'> } | { problem: string } {
  const at = `openings[${index}]`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { problem: `${at} must be an object` };
  const obj = raw as Record<string, unknown>;
  if (typeof obj.score !== 'number' || !Number.isInteger(obj.score) || obj.score < 0 || obj.score > 100) {
    return { problem: `${at}.score must be a whole number from 0 to 100` };
  }
  const summary = typeof obj.summary === 'string' ? oneLine(obj.summary) : '';
  if (summary === '' || summary.length > MAX_SUMMARY_CHARS) {
    return { problem: `${at}.summary must be a string of 1 to ${MAX_SUMMARY_CHARS} characters` };
  }
  let applyHow: PostOpening['applyHow'] = 'unknown';
  if (obj.applyHow !== undefined && obj.applyHow !== null) {
    if (typeof obj.applyHow !== 'string' || !(APPLY_HOWS as readonly string[]).includes(obj.applyHow.trim().toLowerCase())) {
      return { problem: `${at}.applyHow must be one of ${APPLY_HOWS.join(', ')}` };
    }
    applyHow = obj.applyHow.trim().toLowerCase() as PostOpening['applyHow'];
  }
  let workMode: PostOpening['workMode'];
  if (obj.workMode !== undefined && obj.workMode !== null) {
    if (typeof obj.workMode !== 'string' || !(WORK_MODES as readonly string[]).includes(obj.workMode.trim().toLowerCase())) {
      return { problem: `${at}.workMode must be one of ${WORK_MODES.join(', ')}` };
    }
    workMode = obj.workMode.trim().toLowerCase() as PostOpening['workMode'];
  }
  const email = readRef(obj.emailRef, counts.emailCount, `${at}.emailRef`);
  if (email.problem) return { problem: email.problem };
  const link = readRef(obj.linkRef, counts.linkCount, `${at}.linkRef`);
  if (link.problem) return { problem: link.problem };
  let commentText: string | undefined;
  if (obj.commentText !== undefined && obj.commentText !== null) {
    const typed = typeof obj.commentText === 'string' ? plainTyped(oneLine(obj.commentText)).trim() : undefined;
    if (typed === undefined || typed.length > MAX_COMMENT_CHARS) {
      return { problem: `${at}.commentText must be a string of at most ${MAX_COMMENT_CHARS} characters` };
    }
    if (typed !== '') commentText = typed;
  }
  const met = readList(obj.met, `${at}.met`);
  if (met.problem) return { problem: met.problem };
  const gaps = readList(obj.gaps, `${at}.gaps`);
  if (gaps.problem) return { problem: gaps.problem };

  const opening: Omit<PostOpening, 'fits' | 'why'> = { applyHow, score: obj.score, summary: redactContacts(summary).trim() };
  const role = textField(obj.role, MAX_FIELD_CHARS);
  const company = textField(obj.company, MAX_FIELD_CHARS);
  const location = textField(obj.location, MAX_FIELD_CHARS);
  const limitText = textField(obj.limit, MAX_FIELD_CHARS);
  const limit = limitText !== undefined && NO_LIMIT.test(limitText) ? undefined : limitText;
  if (role !== undefined) opening.role = role;
  if (company !== undefined) opening.company = company;
  if (location !== undefined) opening.location = location;
  if (workMode !== undefined) opening.workMode = workMode;
  if (limit !== undefined) opening.limit = limit;
  if (email.ref !== undefined) opening.emailRef = email.ref;
  if (link.ref !== undefined) opening.linkRef = link.ref;
  if (commentText !== undefined) opening.commentText = commentText;
  if (met.list !== undefined) opening.met = met.list;
  if (gaps.list !== undefined) opening.gaps = gaps.list;
  return { opening };
}

/**
 * A reply read as a verdict on a post, or the problem with it, for the correction. `job` is required; when it is true,
 * `openings` holds 1 to 10 openings, each with a whole-number `score` from 0 to 100, a `summary` of 1 to 300 characters,
 * and references that fall inside the post's own placeholders. Every text kept is on one line with contact details replaced.
 */
export function parsePostReply(raw: string, counts: { emailCount: number; linkCount: number } = { emailCount: Infinity, linkCount: Infinity }): ParsedPost {
  const data = extractJson(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, problem: 'reply is not a JSON object' };
  const obj = data as Record<string, unknown>;
  if (typeof obj.job !== 'boolean') return { ok: false, problem: 'job must be true or false' };
  if (!obj.job) return { ok: true, job: false };
  if (!Array.isArray(obj.openings) || obj.openings.length < 1 || obj.openings.length > MAX_OPENINGS) {
    return { ok: false, problem: `openings must be an array of 1 to ${MAX_OPENINGS} openings` };
  }
  const openings: Array<Omit<PostOpening, 'fits' | 'why'>> = [];
  for (const [index, item] of obj.openings.entries()) {
    const read = readOpening(item, index, counts);
    if ('problem' in read) return { ok: false, problem: read.problem };
    openings.push(read.opening);
  }
  return { ok: true, job: true, openings };
}

/** A text's words, lower-cased: runs of letters and digits, so "I'm" gives "i" and "m" whichever apostrophe is used. */
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** How many words either side of the first word that starts with "comment" the asked words must sit within. */
const COMMENT_WINDOW_WORDS = 12;

/**
 * The words to write in a comment on a post, or undefined when the post does not ask for one. A post asks only when its text
 * mentions commenting. The AI's words (`claimed`) are kept only when they are whole words of the post, in the same order, at
 * least two letters and digits in all, and all within twelve words before or after the first word that starts with "comment";
 * case and punctuation do not matter. With no words claimed, a post is asked for
 * `Interested` only when the word "interested" or "interest" sits within the same twelve words of that first "comment" word.
 */
export function askedComment(text: string, claimed: string | undefined): string | undefined {
  if (!/\bcomment/i.test(text)) return undefined;
  if (claimed !== undefined) {
    const want = wordsOf(claimed);
    if (want.join('').length < 2) return undefined;
    const have = wordsOf(text);
    const at = have.findIndex((word) => word.startsWith('comment'));
    if (at < 0) return undefined;
    const from = Math.max(0, at - COMMENT_WINDOW_WORDS);
    const to = Math.min(have.length, at + COMMENT_WINDOW_WORDS + 1);
    for (let start = from; start + want.length <= to; start += 1) {
      if (want.every((word, offset) => have[start + offset] === word)) return claimed;
    }
    return undefined;
  }
  const have = wordsOf(text);
  const at = have.findIndex((word) => word.startsWith('comment'));
  if (at < 0) return undefined;
  const from = Math.max(0, at - COMMENT_WINDOW_WORDS);
  const to = Math.min(have.length, at + COMMENT_WINDOW_WORDS + 1);
  return have.slice(from, to).some((word) => word === 'interested' || word === 'interest') ? 'Interested' : undefined;
}

/** The reply with each opening's `commentText` kept only where the opening says to comment and the post really asks for it. */
function withAskedComments(parsed: Extract<ParsedPost, { ok: true }>, text: string): Extract<ParsedPost, { ok: true }> {
  if (!parsed.job) return parsed;
  const openings = parsed.openings.map((opening) => {
    const { commentText: claimed, ...rest } = opening;
    if (opening.applyHow !== 'comment') return rest;
    const words = askedComment(text, claimed);
    return words === undefined ? rest : { ...rest, commentText: words };
  });
  return { ok: true, job: true, openings };
}

/** The words the post asks to be written in a comment: those of the first fitting opening that says to comment, if any. */
export function askedCommentOf(verdict: PostVerdict): string | undefined {
  if ('unscored' in verdict) return undefined;
  return verdict.openings.find((opening) => opening.fits && opening.applyHow === 'comment' && opening.commentText !== undefined)?.commentText;
}

/**
 * Reads one LinkedIn post with the same flow as the job matcher: one request, one correction from the same provider for an
 * invalid reply, and a wait for the soonest cooldown when every provider is cooling down. A provider failure never throws.
 * Neither the post's text nor the AI's reply is logged, since a reply quotes the post: the log names lengths and the problem
 * found, which names a field.
 */
export class PostScanner {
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

  async scan(request: PostScanRequest): Promise<PostScanOutcome> {
    const messages = postMessages(this.candidate, request);
    const counts = { emailCount: request.emailCount, linkCount: request.linkCount };
    this.log?.debug(`posts: asking the AI about one post of ${request.text.length} characters`);
    const usage: UsageLabel = { purpose: 'post', ...(request.id === undefined ? {} : { about: `post ${request.id}` }) };
    let first: ChatResult;
    try {
      first = await this.firstReply(messages, usage);
    } catch (err) {
      if (err instanceof AllProvidersExhausted) {
        this.log?.debug(`posts: no AI provider could read the post (${err.message})`);
        return { kind: 'unavailable', reason: err.message };
      }
      throw err;
    }
    this.log?.debug(`posts: ${first.provider} (${first.model}) replied with ${first.text.length} characters`);

    let reply = first;
    let parsed = parsePostReply(first.text, counts);
    if (!parsed.ok) {
      this.log?.debug(`posts: ${first.provider} gave an invalid reply (${parsed.problem}), asking it to correct`);
      try {
        reply = await this.chain.completeWith(first.provider, [...messages, ...buildCorrection(first.text, parsed.problem)], { ...usage, correction: true });
      } catch (err) {
        this.log?.debug(`posts: ${first.provider} could not correct it (${describeFailure(err)})`);
        return { kind: 'invalid', provider: first.provider };
      }
      this.log?.debug(`posts: ${reply.provider} (${reply.model}) replied to the correction with ${reply.text.length} characters`);
      parsed = parsePostReply(reply.text, counts);
      if (!parsed.ok) {
        this.log?.debug(`posts: ${first.provider} correction was still invalid (${parsed.problem})`);
        return { kind: 'invalid', provider: first.provider };
      }
    }
    return { kind: 'scanned', parsed: withAskedComments(parsed, request.text), provider: reply.provider, model: reply.model };
  }

  /** The first reply, after the wait for the soonest cooldown when every provider is unavailable and it ends soon enough. */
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
        `posts: the AI providers are cooling down or disabled, so the scan waits ${Math.ceil(waitMs / 1000)} s for the first to be back`,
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

/** The words of a place, lower-cased, split on anything that is not a letter. */
const placeWords = (text: string): string[] => text.toLowerCase().split(/[^\p{L}]+/u).filter((word) => word !== '');

/** True when every word of some listed place is a word of the location, so `new delhi` matches "New Delhi, India" but not "Delhi". */
function matchesPlace(location: string, listed: string[][]): boolean {
  const words = new Set(placeWords(location));
  return listed.some((place) => place.every((word) => words.has(word)));
}

/** Words a location is made of when it only says the work is done from anywhere. */
const REMOTE_WORDS = new Set(['remote', 'anywhere', 'worldwide', 'global', 'wfh', 'work', 'from', 'home', 'virtual', 'fully']);

/** True when the location is nothing but remote words ("Remote", "Anywhere", "WFH", "Work from home"). */
function saysRemote(location: string): boolean {
  const words = placeWords(location);
  return words.length > 0 && words.every((word) => REMOTE_WORDS.has(word));
}

/**
 * Says which openings fit the owner and why the others do not, in this order: a stated limit (the AI is told to state only a
 * limit the candidate does not meet, so any limit counts); a place the owner did not list (an onsite or hybrid opening, or one
 * of unknown work mode with a location that does not only say remote, none of whose location words is in `places`; a remote
 * opening fits whatever its location says, since the AI states a remote opening open only to another country as a limit); a
 * score under `minScore`. An address is not part of fitting: an opening that fits and names none is kept, and only an opening
 * that fits and names an address is handed to the Emails page. A place matches when all of its words are in the location, each
 * as written: `Bangalore` is not `bengaluru` unless listed.
 */
export function judgeOpenings(
  openings: ReadonlyArray<Omit<PostOpening, 'fits' | 'why'>>,
  rule: { minScore: number; places: string[] | 'any' },
): PostOpening[] {
  const listed = rule.places === 'any' ? undefined : rule.places.map(placeWords).filter((words) => words.length > 0);
  return openings.map((opening): PostOpening => {
    const verdict = (fits: boolean, why?: PostOpening['why']): PostOpening => (fits ? { ...opening, fits } : { ...opening, fits, why });
    if (opening.limit !== undefined && opening.limit.trim() !== '') return verdict(false, 'limit');
    const mode = opening.workMode;
    const unknownMode = mode === undefined || mode === 'unknown';
    // A location made only of remote words is a remote opening, whatever work mode the AI gave.
    const remote = mode === 'remote' || (unknownMode && opening.location !== undefined && saysRemote(opening.location));
    const placed = !remote && (mode === 'onsite' || mode === 'hybrid' || (unknownMode && opening.location !== undefined));
    if (placed && listed !== undefined && opening.location !== undefined && !matchesPlace(opening.location, listed)) {
      return verdict(false, 'elsewhere');
    }
    if (opening.score < rule.minScore) return verdict(false, 'score');
    return verdict(true);
  });
}
