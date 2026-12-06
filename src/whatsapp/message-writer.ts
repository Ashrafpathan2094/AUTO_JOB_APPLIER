import type { CandidateProfile } from '../ai/prompt';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../ai/types';
import type { ChainLike } from '../answering/ai-answerer';
import { hasContactDetails, readBracketedAddresses, redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import { extractContacts, phonesInText } from '../core/jd-contacts';
import type { Logger } from '../core/logger';
import { cutSignOff, MAX_DESCRIPTION_CHARS } from '../email/email-writer';

/** What one message is written from: the job and its description. The recipient's number is never part of it. */
export interface WhatsAppRequest {
  job: { title: string; company: string };
  /** The job's description, as the site gave it. Contact details are taken out before it is sent anywhere. */
  description: string;
  /** A reference to the job for the AI usage log (`naukri:123456`); never a number or a name. */
  about?: string;
}

export interface WhatsAppText {
  text: string;
  provider: string;
  model: string;
}

export const MIN_WORDS = 12;
export const MAX_WORDS = 45;
export const MAX_CHARS = 320;
export const MAX_LINE_BREAKS = 2;

/** What a message is compared by: lower case, a run of spaces one space. */
const normalize = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();
/** What a company's name is compared by: its letters and digits only, in lower case. */
const lettersAndDigits = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The words a company's legal form, or a word any company has, adds: a person leaves them out when naming it. */
const GENERIC_WORDS: ReadonlySet<string> = new Set([
  ...['pvt', 'private', 'ltd', 'limited', 'inc', 'incorporated', 'llp', 'llc', 'corp', 'corporation', 'co', 'company'],
  ...['technologies', 'technology', 'tech', 'infotech', 'services', 'solutions', 'systems', 'software', 'india', 'global'],
  ...['group', 'consulting', 'labs', 'lab', 'digital', 'worldwide', 'international', 'enterprises'],
]);
/** A domain ending a company's name may carry (`Dream11.in`). */
const DOMAIN_ENDING = /\.(?:co\.in|com|in|io|org|net|co|ai|app|dev)\s*$/i;
/** A word of a company's name must be this long, in letters and digits, to be asked for. */
const MIN_NAME_WORD = 3;

/**
 * Whether a message names the company the job names, by the name as people say it. The bracketed parts, a trailing domain ending, and
 * the legal and generic words (Pvt, Ltd, Technologies, Services, India, Global, Group, and the like) are dropped; the message passes
 * when it holds the first word left of three or more letters or digits, or the whole name left (letters and digits only, any case).
 * A name with no such word asks for nothing. With "Capgemini Technology Services India Limited" the word is "Capgemini"; "Foo (India)"
 * asks for "Foo", and "Dream11.in" for "Dream11"; "Acme Pvt Ltd" for "Acme"; "AB" and "Services Ltd" ask for nothing.
 */
export function namesCompany(message: string, company: string): boolean {
  const plain = company.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').trim().replace(DOMAIN_ENDING, '');
  const words = plain.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '' && !GENERIC_WORDS.has(word.toLowerCase()));
  const first = words.find((word) => word.length >= MIN_NAME_WORD);
  if (first === undefined) return true;
  const said = lettersAndDigits(message);
  return said.includes(lettersAndDigits(first)) || said.includes(lettersAndDigits(words.join('')));
}

/** An address with its scheme, `www.`, `wa.me/`, or `whatsapp://`: everything up to the next space. */
const URLISH = /(?:https?:\/\/|www\.|wa\.me\/|whatsapp:\/\/)[^\s<>"']+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The text with every contact detail the strict reader (src/core/jd-contacts.ts) finds, and every one redactContacts finds, replaced:
 * addresses and links as `[email]` and `[link]`, then each hit of phonesInText (its text as written) as `[phone]`, then redactContacts.
 * It catches what redactContacts alone leaves, numbers shorter or more widely spaced than ten digits close together:
 * - `Call 022 4123 4567` is `Call [phone]`; `+353 1 234 567` (nine digits after the +) is `[phone]`;
 * - `9820012345 / 9820012346` is `[phone] / [phone]`; `hr@acme.org` is `[email]`; `https://acme.in/careers` and `www.acme.in` are `[link]`;
 * - a text with none of these, and a year, a salary, or `Job ID: 123`, comes back as it was.
 * It is what a description or a job's name goes through before any request, and what a reply is checked against.
 */
export function maskedForAi(text: string): string {
  let out = readBracketedAddresses(text).replace(EMAIL, '[email]').replace(URLISH, '[link]');
  for (const contact of extractContacts({ text })) {
    if (contact.kind === 'phone') continue;
    const forms = contact.kind === 'link' ? [contact.value, contact.value.replace(/\/$/, '')] : [contact.value];
    for (const form of forms) out = out.replace(new RegExp(escapeRegExp(form), 'gi'), contact.kind === 'link' ? '[link]' : '[email]');
  }
  const hits = phonesInText(out).sort((a, b) => b.index - a.index);
  for (const hit of hits) out = `${out.slice(0, hit.index)}[phone]${out.slice(hit.index + hit.written.length)}`;
  return redactContacts(out);
}

/** Markdown, or WhatsApp's own marks for bold and italics: a star or backtick, doubled underscores or tildes, a heading, or a list line. */
const MARKDOWN = /[*`]|__|~~|^\s*(#{1,6}\s|[-\u{2022}]\s|\d+[.)]\s)/mu;
/** A bare name ending in a common top-level domain, not followed by a letter. */
const BARE_DOMAIN = /\b[a-z0-9-]+\.(com|in|io|org|ai|dev|app|me|ly|co)(?![a-z])/gi;

/**
 * Whether a text holds a link: an address with its scheme or `www.`, or a bare name ending in a common top-level domain.
 * `example.com` and `acme.in/careers` are links; `experience.In my` (a full stop with no space after it, and a capitalised word) is not.
 */
export function hasLink(text: string): boolean {
  if (/https?:\/\/|www\./i.test(text)) return true;
  for (const match of text.matchAll(BARE_DOMAIN)) {
    if (!/^[A-Z][a-z]+$/.test(match[1] ?? '')) return true;
  }
  return false;
}
/** The message says a resume or CV is attached, sent, or enclosed, in either order. */
const SAYS_ATTACHED = /\b(?:resume|cv)\b[^.!?\n]{0,40}\b(?:attach\w*|enclos\w*|send\w*|sent|shar\w*|here)\b|\b(?:attach\w*|enclos\w*|send\w*|shar\w*)\b[^.!?\n]{0,40}\b(?:resume|cv)\b/i;

/**
 * Why a message cannot be used, or undefined when it can (design 4.2): fewer than 12 or more than 45 words, over 320 characters,
 * over two line breaks, a link, an email address or phone number, markdown, a bracket, brace, or angle bracket, an emoji; the
 * company's name missing when the job names one (letters and digits only, any case, its legal form left out; a name of one or two
 * characters is not required); the resume said to be attached when it will not be (`attachResume` false); or the same text as an
 * earlier message (`earlier`, in any case and spacing). The phrase reads after "That message".
 */
export function messageProblem(text: string, options: { company: string; earlier: ReadonlySet<string>; attachResume: boolean }): string | undefined {
  const message = text.replace(/\r\n?/g, '\n').trim();
  if (message === '') return 'is empty';
  const words = message.split(/\s+/).length;
  if (words < MIN_WORDS) return `has ${words} words, fewer than ${MIN_WORDS}`;
  if (words > MAX_WORDS) return `has ${words} words, more than ${MAX_WORDS}`;
  if (message.length > MAX_CHARS) return `has ${message.length} characters, more than ${MAX_CHARS}`;
  const breaks = message.split('\n').length - 1;
  if (breaks > MAX_LINE_BREAKS) return `has ${breaks} line breaks, more than ${MAX_LINE_BREAKS}`;
  if (hasContactDetails(message)) return 'has an email address or a phone number';
  if (hasLink(message)) return 'has a link';
  // What the strict reader finds that redactContacts does not (a number of eight or nine digits after a +, `022 4123 4567`).
  if (maskedForAi(message) !== message) return 'has an email address or a phone number';
  if (MARKDOWN.test(message)) return 'has markdown or a mark such as stars or backticks, in a plain-text message';
  if (/[[\]{}<>]/.test(message)) return 'has brackets, braces, or angle brackets, as a template would';
  if (/\p{Extended_Pictographic}/u.test(message)) return 'has an emoji';
  if (!namesCompany(message, options.company)) return `does not name the company, ${options.company.trim()}`;
  if (!options.attachResume && SAYS_ATTACHED.test(message)) return 'says the resume is attached, when it is not';
  if (options.earlier.has(normalize(message))) return 'is the same as an earlier message';
  return undefined;
}

/** A label a reply may put before the message ("Message:"), plain or in markdown. */
const MESSAGE_LABEL = /^[\s#>*_]*(?:whatsapp\s+)?message[\s*_]*:[\s*_]*/i;

/**
 * A reply's message: without code fences, a "Message:" label, quotation marks around it, or a sign-off near the end ("Regards,"
 * and the name under it); the lines' ends trimmed and runs of blank lines made one.
 */
export function parseMessageReply(reply: string): string {
  let text = reply.trim().replace(/^```[a-z]*\s*|\s*```$/gi, '').trim().replace(MESSAGE_LABEL, '');
  text = text.replace(/^["\u{201c}\u{201d}]+|["\u{201c}\u{201d}]+$/gu, '').trim();
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\s+$/, ''));
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  const kept = cutSignOff(lines);
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * How the message is to be written, in the voice of TYPED_ANSWER_RULES (src/ai/prompt.ts): what a person would type, short and
 * exact. The limits are named in words and kept by messageProblem, which asks again when a reply breaks one.
 */
const SYSTEM_PROMPT = [
  'You write the WhatsApp message a job seeker sends to a recruiter about one job.',
  'It must be very small and precise: one short paragraph of 20 to 35 words, in plain text, the way a person types on a phone.',
  'Write in the first person, as the candidate, in plain everyday words and no more of them than the message needs.',
  'In this order: a one-word greeting ("Hello," or "Hi,"); who you are in a few words, with your first name when the user message gives it, your role, and your years of experience;',
  'the role you are writing about, and the company only when the Job line gives one (when it gives none, name no company and take none from the description);',
  'one concrete point where the candidate resume meets what the job asks; and a short ask for a chance to talk.',
  'When the user message says the resume is attached, say so in a few words, inside that ask. When it says the resume is not attached, do not mention a resume or a file at all.',
  'Use only facts the resume states: never invent experience, employers, numbers, or skills.',
  'None of the words a brochure uses, such as leverage, passionate, cutting-edge, robust, seamless, or innovative.',
  'No flattery, no filler, no courtesy at the end, no sign-off, and no name at the end.',
  'No links, email addresses, phone numbers, emoji, markdown, lists, brackets, or placeholders such as [Company].',
  'Reply with the message alone: no quotes and no label.',
].join(' ');

/** The job as the prompt and the log name it, without any contact detail a title or company name might hold. */
const jobName = (request: WhatsAppRequest): string =>
  maskedForAi(request.job.company.trim() === '' ? request.job.title : `${request.job.title} at ${request.job.company}`);

function writerMessages(candidate: CandidateProfile, request: WhatsAppRequest, options: { firstName?: string; attachResume: boolean }): ChatMessage[] {
  const user = [
    candidate.label,
    candidate.text.trim(),
    '',
    options.firstName === undefined ? 'Your first name: not given, so give none.' : `Your first name: ${options.firstName}`,
    `Job: ${jobName(request)}`,
    options.attachResume ? 'The resume is attached to the message as a file.' : 'The resume is not attached.',
    '',
    'Job description:',
    maskedForAi(request.description).slice(0, MAX_DESCRIPTION_CHARS).trim() || '(none given: write from the title and company)',
    '',
    'Write the message now: 20 to 35 words.',
  ].join('\n');
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/**
 * Writes one WhatsApp message per number (design 4.2), from the AI chain the runs use. One request, which never holds a number; a
 * message that fails messageProblem's checks is asked for once more from the same provider, with the reason; a second failure, or no
 * provider answering, gives nothing, with the reason in the log (never the text). A message it gives is remembered, so no later one
 * is the same. When no provider answered at all, `unavailable` says why. Each call is recorded in the AI usage log as `whatsapp`.
 */
export class WhatsAppWriter {
  private readonly earlier: Set<string>;
  private noProvider?: string;

  constructor(
    private readonly chain: ChainLike,
    private readonly candidate: CandidateProfile,
    private readonly options: { firstName?: string; attachResume: boolean },
    earlier: Iterable<string>,
    private readonly log?: Logger,
  ) {
    this.earlier = new Set([...earlier].map(normalize));
  }

  /** Why no AI provider could take the last message asked for; undefined once one did. */
  get unavailable(): string | undefined {
    return this.noProvider;
  }

  readonly write = async (request: WhatsAppRequest): Promise<WhatsAppText | undefined> => {
    const messages = writerMessages(this.candidate, request, this.options);
    const about = request.about === undefined ? {} : { about: request.about };
    const check = (text: string): string | undefined =>
      messageProblem(text, { company: request.job.company, earlier: this.earlier, attachResume: this.options.attachResume });
    let result: ChatResult;
    try {
      result = await this.chain.complete(messages, { purpose: 'whatsapp', ...about });
    } catch (err) {
      if (err instanceof AllProvidersExhausted) {
        this.noProvider = err.message;
        this.log?.debug(`whatsapp: no AI provider could write the message for ${jobName(request)} (${err.message})`);
        return undefined;
      }
      throw err;
    }
    this.noProvider = undefined;
    let text = parseMessageReply(result.text);
    let problem = check(text);
    if (problem !== undefined) {
      this.log?.debug(`whatsapp: ${result.provider} wrote a message that ${problem}; asking once more`);
      try {
        result = await this.chain.completeWith(
          result.provider,
          [
            ...messages,
            { role: 'assistant', content: result.text },
            { role: 'user', content: `That message ${problem}. Write it again, following every rule, as the message alone.` },
          ],
          { purpose: 'whatsapp', correction: true, ...about },
        );
      } catch (err) {
        this.log?.debug(`whatsapp: ${result.provider} could not write it again (${describeFailure(err)})`);
        return undefined;
      }
      text = parseMessageReply(result.text);
      problem = check(text);
    }
    if (problem !== undefined) {
      this.log?.info(`whatsapp: the message for ${jobName(request)} still ${problem}, so it is left for a later press`);
      return undefined;
    }
    this.earlier.add(normalize(text));
    return { text, provider: result.provider, model: result.model };
  };
}
