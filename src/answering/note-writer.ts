import type { CandidateProfile } from '../ai/prompt';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../ai/types';
import { hasContactDetails, redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import type { JobRef } from '../core/types';
import { plainTyped } from '../core/typed-text';
import type { ChainLike } from './ai-answerer';

/** What a note is written for: the box's question, the job, and its description. */
export interface NoteRequest {
  /** The box's label: the startup's question. Contact details are taken out before it is sent anywhere. */
  question: string;
  /** The job; its site and id, when given, are what the AI usage log names it by. */
  job: Pick<JobRef, 'title' | 'company'> & Partial<Pick<JobRef, 'portal' | 'id'>>;
  /** The job's description, as the site gave it. Contact details are taken out before it is sent anywhere. */
  description: string;
  /** The box's own character limit, when it has one. */
  maxLength?: number;
}

export interface NoteResult {
  text: string;
  provider: string;
  model: string;
}

/** Writes the note for one box, or gives nothing when no provider can write one that passes its checks. */
export type WriteNote = (request: NoteRequest) => Promise<NoteResult | undefined>;

/**
 * A box asking for a short fact (a link, a figure, a date, a place, a contact) is an ordinary question for the answer tiers;
 * every other box, the empty label included, gets a note written for the job (spec section 6).
 */
const SHORT_FACT =
  /\b(links?|urls?|github|portfolio|linkedin|website|salary|ctc|compensation|expected pay|notice|how many|years of experience|number|date|when can you start|start date|joining|city|location|phone|mobile|e-?mail)\b/i;

/**
 * A box that asks for an account in the candidate's own words is open whatever fact it also names ("Tell us about a project,
 * with links"): it starts with why, what interests, how would you, or explain, or asks to tell about, describe, walk through,
 * or give an example. "Share your GitHub link" and "What is your notice period?" stay short facts.
 */
const OPEN_CUE = /^\s*(why\b|what (interests|excites|draws|attracts|motivates)\b|how would you\b|explain\b)|\b(tell (us|me)( more)? about|describe|walk (us|me) through|give (us|me) an example)\b/i;

export function isOpenQuestion(label: string): boolean {
  return OPEN_CUE.test(label) || !SHORT_FACT.test(label);
}

/** The most of a description a note's request carries: the free providers count tokens per minute (spec Review Focus 2). */
const MAX_DESCRIPTION_CHARS = 4000;
const MIN_WORDS = 40;
const MAX_WORDS = 200;
/** In a box with its own limit, the word floor comes down to one word for every ten characters it takes, never below one word. */
const CHARS_PER_WORD = 10;

/** A note for comparing: a note saved with a look-alike hyphen is the same note as one typed with the plain one. */
const normalizeNote = (text: string): string => plainTyped(text).toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Why a note cannot be used, or undefined when it can (spec section 7): empty, too short or too long, over the box's limit,
 * holding template brackets, a contact detail, or a link, or the same as an earlier note.
 */
export function noteProblem(text: string, maxLength: number | undefined, earlier: ReadonlySet<string>): string | undefined {
  const trimmed = text.trim();
  // However small the box, an empty note is never one.
  if (trimmed === '') return 'is empty';
  const words = trimmed.split(/\s+/).length;
  const floor = maxLength === undefined ? MIN_WORDS : Math.max(1, Math.min(MIN_WORDS, Math.floor(maxLength / CHARS_PER_WORD)));
  if (words < floor) return `has ${words} words, fewer than ${floor}`;
  if (words > MAX_WORDS) return `has ${words} words, more than ${MAX_WORDS}`;
  if (maxLength !== undefined && trimmed.length > maxLength) return `is ${trimmed.length} characters long, over the box's ${maxLength}`;
  if (/[[\]{}<>]/.test(trimmed)) return 'has brackets, braces, or angle brackets, as a template would';
  if (hasContactDetails(trimmed)) return 'has an email address or a phone number';
  if (/https?:\/\/|www\./i.test(trimmed)) return 'has a link';
  if (earlier.has(normalizeNote(trimmed))) return 'is the same as an earlier note';
  return undefined;
}

const SYSTEM_PROMPT = [
  'You write the short note a candidate sends with a job application, answering the question in the application box.',
  'Write in the first person, as the candidate, in plain text: no markdown, no lists, no placeholders such as [Company],',
  'no greeting to a person the job description does not name, and no sign-off or name.',
  'Use only facts the candidate resume states; never invent experience, employers, numbers, or skills.',
  'Name two or three specific points where the resume meets what the job description asks, and say what draws the candidate',
  'to the role from what the description says.',
  'Leave out salary, notice period, links, email addresses, and phone numbers.',
  'Reply with the note only.',
].join(' ');

function noteMessages(candidate: CandidateProfile, request: NoteRequest): ChatMessage[] {
  const length =
    request.maxLength === undefined
      ? 'Write 70 to 150 words.'
      : `The box takes at most ${request.maxLength} characters: write fewer than ${request.maxLength} characters, and no more than 150 words.`;
  const user = [
    candidate.label,
    candidate.text.trim(),
    '',
    `Job: ${request.job.title} at ${request.job.company}`,
    '',
    'Job description:',
    redactContacts(request.description).slice(0, MAX_DESCRIPTION_CHARS).trim() || '(none given)',
    '',
    // The label is the startup's own text, which can hold a contact detail, so it is redacted as the description is.
    `Question in the box: ${redactContacts(request.question).trim() || 'A note to the hiring team'}`,
    '',
    length,
  ].join('\n');
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/**
 * A reply without what providers wrap a text in (code fences, a "Note:" label, surrounding quotes), as one paragraph: the box
 * is filled with it as one (the filler turns line breaks into spaces), so the note recorded is the note typed. Its characters
 * are the ones a keyboard types (see plainTyped), as a note a person wrote would have.
 */
function cleanNote(reply: string): string {
  let text = plainTyped(reply).trim().replace(/^```[a-z]*\s*|\s*```$/gi, '').trim();
  text = text.replace(/^(note|answer)\s*:\s*/i, '').trim();
  const quoted = /^["\u201c'](.*)["\u201d']$/s.exec(text);
  if (quoted) text = quoted[1].trim();
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Writes the note for each open question a Wellfound box asks (spec section 7). One request; a note that fails its checks is
 * asked for once more from the same provider, with the reason; a second failure, or no provider answering, gives nothing. A
 * note it gives is remembered, so no later job gets the same text. When no provider answered at all, `unavailable` says why
 * (runNotes stops the run on it).
 */
export class NoteWriter {
  private readonly earlier: Set<string>;
  private noProvider?: string;

  constructor(
    private readonly chain: ChainLike,
    private readonly candidate: CandidateProfile,
    earlier: Iterable<string>,
    private readonly log?: Logger,
  ) {
    this.earlier = new Set([...earlier].map(normalizeNote));
  }

  /** Why no AI provider could take the last note asked for (each failing, cooling down, or disabled); undefined once one did. */
  get unavailable(): string | undefined {
    return this.noProvider;
  }

  readonly write: WriteNote = async (request) => {
    const messages = noteMessages(this.candidate, request);
    const about = request.job.portal !== undefined && request.job.id !== undefined ? `${request.job.portal}:${request.job.id}` : undefined;
    let result: ChatResult;
    try {
      result = await this.chain.complete(messages, { purpose: 'note', ...(about === undefined ? {} : { about }) });
    } catch (err) {
      if (err instanceof AllProvidersExhausted) {
        // Said once, by the run that stops on it (runNotes); here only for the debug log.
        this.noProvider = err.message;
        this.log?.debug(`note: no AI provider could write the note for ${request.job.title} at ${request.job.company} (${err.message})`);
        return undefined;
      }
      throw err;
    }
    this.noProvider = undefined;
    let text = cleanNote(result.text);
    let problem = noteProblem(text, request.maxLength, this.earlier);
    if (problem !== undefined) {
      this.log?.debug(`note: ${result.provider} wrote a note that ${problem}; asking once more`);
      try {
        result = await this.chain.completeWith(result.provider, [
          ...messages,
          { role: 'assistant', content: result.text },
          { role: 'user', content: `That note ${problem}. Write it again, following every rule, and reply with the note only.` },
        ], { purpose: 'note', correction: true, ...(about === undefined ? {} : { about }) });
      } catch (err) {
        this.log?.debug(`note: ${result.provider} could not write it again (${describeFailure(err)})`);
        return undefined;
      }
      text = cleanNote(result.text);
      problem = noteProblem(text, request.maxLength, this.earlier);
    }
    if (problem !== undefined) {
      this.log?.info(`note: the note for ${request.job.title} at ${request.job.company} still ${problem}, so the job is left for a later run`);
      return undefined;
    }
    this.earlier.add(normalizeNote(text));
    return { text, provider: result.provider, model: result.model };
  };
}

/** What a run hands the portal to write Wellfound's notes, and why the run stops when no AI provider can write one. */
export interface RunNotes {
  writeNote: WriteNote;
  /**
   * Set once a note was asked for and no AI provider could write it: none is set up (AI_PROVIDERS=none), or every one failed or
   * is cooling down. Every later job would ask for one too, so the run stops. A note that only failed its checks sets nothing:
   * that one job is skipped and the run goes on.
   */
  stopReason: () => string | undefined;
}

/**
 * The note writing of one run. `writer` gives the run's NoteWriter once the AI is set up, and undefined with no AI provider:
 * the portal is built before the AI is.
 */
export function runNotes(writer: () => NoteWriter | undefined): RunNotes {
  let why: string | undefined;
  return {
    writeNote: async (request) => {
      const current = writer();
      if (current === undefined) {
        why ??= 'AI_PROVIDERS is none';
        return undefined;
      }
      const note = await current.write(request);
      // The providers' own words, on one clean line: they are printed when the run ends.
      if (note === undefined && current.unavailable !== undefined) why ??= describeFailure(current.unavailable.replace(/^no provider could answer:\s*/i, ''));
      return note;
    },
    stopReason: () => (why === undefined ? undefined : `no AI provider can write Wellfound's notes (${why}), so the jobs that ask for one are left for a later run`),
  };
}
