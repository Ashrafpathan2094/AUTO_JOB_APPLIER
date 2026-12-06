import type { CandidateProfile } from '../ai/prompt';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../ai/types';
import type { ChainLike } from '../answering/ai-answerer';
import { hasContactDetails, redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';

/** What one email is written from: the job and its description. The recipient's address is never part of it. */
export interface EmailRequest {
  job: { title: string; company: string };
  /** The job's description, as the site gave it. Contact details are taken out before it is sent anywhere. */
  description: string;
}

export interface EmailText {
  subject: string;
  body: string;
  provider: string;
  model: string;
}

/** The most of a description a request carries: the free providers count tokens per minute. */
export const MAX_DESCRIPTION_CHARS = 4000;
const MIN_SUBJECT_CHARS = 8;
const MAX_SUBJECT_CHARS = 120;
const MIN_WORDS = 90;
const MAX_WORDS = 230;

const normalize = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** Markdown a plain-text email shows as it is: bold or italics by doubled stars or underscores, or a `#` heading line. */
const MARKDOWN = /\*\*|__|^\s*#{1,6}\s/m;

/**
 * Why an email cannot be used, or undefined when it can (design: Writing): a subject too short, too long, or over two lines; a
 * body too short or too long; template brackets, markdown, a contact detail, or a link anywhere; or the same body as an
 * earlier email.
 */
export function emailProblem(subject: string, body: string, earlier: ReadonlySet<string>): string | undefined {
  const s = subject.trim();
  const b = body.trim();
  if (/[\r\n]/.test(s)) return 'has a subject over more than one line';
  if (s.length < MIN_SUBJECT_CHARS) return `has a subject of ${s.length} characters, fewer than ${MIN_SUBJECT_CHARS}`;
  if (s.length > MAX_SUBJECT_CHARS) return `has a subject of ${s.length} characters, more than ${MAX_SUBJECT_CHARS}`;
  if (b === '') return 'has no body';
  const words = b.split(/\s+/).length;
  if (words < MIN_WORDS) return `has a body of ${words} words, fewer than ${MIN_WORDS}`;
  if (words > MAX_WORDS) return `has a body of ${words} words, more than ${MAX_WORDS}`;
  if (/[[\]{}<>]/.test(`${s} ${b}`)) return 'has brackets, braces, or angle brackets, as a template would';
  if (MARKDOWN.test(s) || MARKDOWN.test(b)) return 'has markdown (double stars or underscores, or a # heading) in a plain-text email';
  if (hasContactDetails(`${s}\n${b}`)) return 'has an email address or a phone number';
  if (/https?:\/\/|www\./i.test(`${s} ${b}`)) return 'has a link';
  if (earlier.has(normalize(b))) return 'is the same as an earlier email';
  return undefined;
}

/** A closing line ("Best regards,", "Thanks & Regards,") a body may end with: the tool adds its own sign-off and signature. */
const SIGN_OFF =
  /^(with )?(best( regards| wishes)?|kind regards|warm(est)? regards|regards|sincerely|yours (sincerely|truly|faithfully)|thanks( (and|&) regards| again)?|thank you|many thanks|cheers),?$/i;
/** How far from the end a sign-off is looked for: it and the name lines under it are cut. */
const SIGN_OFF_WINDOW = 4;

/** A "Subject:" or "Body:" label as a reply may write it: plain, bold, italic, or after a markdown heading or quote mark. */
const label = (name: string): RegExp => new RegExp(`^[\\s#>*_]*${name}[\\s*_]*:[\\s*_]*`, 'i');
const SUBJECT_LABEL = label('subject');
const BODY_LABEL = label('body');
/** Markdown emphasis around a whole line. */
const unwrap = (line: string): string => line.trim().replace(/^[*_]+|[*_]+$/g, '').trim();

/**
 * The lines of a body without a sign-off near their end ("Best regards,", within the last four lines) and the name lines under
 * it: the tool adds its own sign-off and signature, to an AI's email and to the owner's template alike.
 */
export function cutSignOff(lines: string[]): string[] {
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - SIGN_OFF_WINDOW); i -= 1) {
    if (SIGN_OFF.test(unwrap(lines[i]))) return lines.slice(0, i);
  }
  return lines;
}

/**
 * A reply's subject and body: the "Subject:" line and what follows it, without code fences, labels (markdown ones too), or
 * emphasis around the subject, the paragraphs kept, and a sign-off near the end cut with the lines under it. No "Subject:"
 * line gives an empty subject, which fails the checks.
 */
export function parseEmailReply(reply: string): { subject: string; body: string } {
  const text = reply.trim().replace(/^```[a-z]*\s*|\s*```$/gi, '').trim();
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((line) => SUBJECT_LABEL.test(line));
  const subject = at < 0 ? '' : unwrap(lines[at].replace(SUBJECT_LABEL, '')).replace(/^["“]|["”]$/g, '').trim();
  let body = (at < 0 ? lines : lines.slice(at + 1)).map((line) => line.replace(/\s+$/, ''));
  while (body.length > 0 && body[0].trim() === '') body.shift();
  if (body.length > 0 && BODY_LABEL.test(body[0])) {
    const rest = body[0].replace(BODY_LABEL, '').trim();
    body = rest === '' ? body.slice(1) : [rest, ...body.slice(1)];
  }
  while (body.length > 0 && body[0].trim() === '') body.shift();
  while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();
  body = cutSignOff(body);
  while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();
  return { subject, body: body.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}

const SYSTEM_PROMPT = [
  'You write the short email a job seeker sends to a recruiter about one job, with the resume attached.',
  'Write in the first person, as the candidate, in plain text: no markdown, no lists, no placeholders such as [Company].',
  'Start the body with "Hello," and greet no one by a name the job description does not give.',
  'Say which role you are writing about, and at which company only when the Job line gives one; when it gives none, name no company and take none from the description.',
  'Make two or three specific points where the candidate resume meets what the job description asks, using only facts the',
  'resume states: never invent experience, employers, numbers, or skills.',
  'Say the resume is attached, and ask for a chance to talk.',
  'Leave out salary, notice period, links, email addresses, phone numbers, a sign-off, and the candidate name: they are added after.',
  'Reply in this form: a first line "Subject: " with the subject, an empty line, then the body.',
].join(' ');

/** The job as the prompt and the log name it, without any contact detail a title or company name might hold. */
const jobName = (request: EmailRequest): string =>
  redactContacts(request.job.company.trim() === '' ? request.job.title : `${request.job.title} at ${request.job.company}`);

function emailMessages(candidate: CandidateProfile, request: EmailRequest): ChatMessage[] {
  const user = [
    candidate.label,
    candidate.text.trim(),
    '',
    `Job: ${jobName(request)}`,
    '',
    'Job description:',
    redactContacts(request.description).slice(0, MAX_DESCRIPTION_CHARS).trim() || '(none given: write from the title and company)',
    '',
    'Write a subject of at most 80 characters and a body of 120 to 180 words.',
  ].join('\n');
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/**
 * Writes one email per job (design: Writing), from the AI chain the runs use. One request; an email that fails its checks is
 * asked for once more from the same provider, with the reason; a second failure, or no provider answering, gives nothing. An
 * email it gives is remembered, so no later one has the same body. When no provider answered at all, `unavailable` says why.
 */
export class EmailWriter {
  private readonly earlier: Set<string>;
  private noProvider?: string;

  constructor(
    private readonly chain: ChainLike,
    private readonly candidate: CandidateProfile,
    earlier: Iterable<string>,
    private readonly log?: Logger,
  ) {
    this.earlier = new Set([...earlier].map(normalize));
  }

  /** Why no AI provider could take the last email asked for; undefined once one did. */
  get unavailable(): string | undefined {
    return this.noProvider;
  }

  readonly write = async (request: EmailRequest): Promise<EmailText | undefined> => {
    const messages = emailMessages(this.candidate, request);
    let result: ChatResult;
    try {
      result = await this.chain.complete(messages, { purpose: 'email' });
    } catch (err) {
      if (err instanceof AllProvidersExhausted) {
        this.noProvider = err.message;
        this.log?.debug(`email: no AI provider could write the email for ${jobName(request)} (${err.message})`);
        return undefined;
      }
      throw err;
    }
    this.noProvider = undefined;
    let email = parseEmailReply(result.text);
    let problem = emailProblem(email.subject, email.body, this.earlier);
    if (problem !== undefined) {
      this.log?.debug(`email: ${result.provider} wrote an email that ${problem}; asking once more`);
      try {
        result = await this.chain.completeWith(result.provider, [
          ...messages,
          { role: 'assistant', content: result.text },
          { role: 'user', content: `That email ${problem}. Write it again, following every rule, in the same form.` },
        ], { purpose: 'email', correction: true });
      } catch (err) {
        this.log?.debug(`email: ${result.provider} could not write it again (${describeFailure(err)})`);
        return undefined;
      }
      email = parseEmailReply(result.text);
      problem = emailProblem(email.subject, email.body, this.earlier);
    }
    if (problem !== undefined) {
      this.log?.info(`email: the email for ${jobName(request)} still ${problem}, so it is left for a later press`);
      return undefined;
    }
    this.earlier.add(normalize(email.body));
    return { subject: email.subject, body: email.body, provider: result.provider, model: result.model };
  };
}
