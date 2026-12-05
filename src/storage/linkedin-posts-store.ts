import { createHash } from 'node:crypto';
import type { Logger } from '../core/logger';
import { appendJsonl, readJsonl } from './jsonl';

/** The file in the data folder that keeps every LinkedIn post a run read, one line per reading. */
export const LINKEDIN_POSTS_FILE = 'linkedin-posts.jsonl';

/** One opening a job post offers, as the AI scored it against the resume. */
export interface PostOpening {
  role?: string;
  /** The company the post names for the opening; never the author's name. */
  company?: string;
  location?: string;
  workMode?: 'remote' | 'hybrid' | 'onsite' | 'unknown';
  /** A limit the post puts on who may apply, in its words. */
  limit?: string;
  applyHow: 'email' | 'link' | 'comment' | 'message' | 'unknown';
  /** The number of the address (`[email N]`) the post gives for this opening. */
  emailRef?: number;
  /** The number of the link (`[link N]`) the post gives for this opening. */
  linkRef?: number;
  /** When applyHow is comment: the word or short phrase the post asks people to write in a comment, in a form the post really holds. */
  commentText?: string;
  score: number;
  summary: string;
  met?: string[];
  gaps?: string[];
  fits: boolean;
  /** Why an opening that does not fit does not: the score, a place the owner did not list, or a limit on who may apply. */
  why?: 'score' | 'elsewhere' | 'limit';
}

/** What the AI made of a post, or why it could not be scored. */
export type PostVerdict = { job: boolean; openings: PostOpening[]; provider: string; model: string } | { unscored: string };

/**
 * One post as a run read it. The author's name, the post's text, its addresses, and its links are third parties' details: they
 * stay in this file and the dashboard, are never sent to an AI service, and the log only counts them.
 */
export interface PostLine {
  id: string;
  url: string;
  /** The search line that found the post. */
  search: string;
  author: { name: string; headline?: string; url?: string };
  /** How long ago LinkedIn says the post was made, as it shows it. */
  age: string;
  postedAt?: string;
  text: string;
  /** From `textHashOf`: the same text posted again is recognised by it. */
  textHash: string;
  emails: string[];
  links: Array<{ value: string; text?: string }>;
  verdict: PostVerdict;
  /** The hash of the resume the post was scored against. */
  resumeHash?: string;
  /** The addresses this reading handed to the Emails page. */
  queued: string[];
  /** True when a dry run wrote the line: it queued nothing, so a live run reads the post again. */
  dryRun?: boolean;
  runId: string;
  at: string;
}

/** The first 16 hex digits of the SHA-256 of the text lower-cased with white space collapsed. */
export function textHashOf(text: string): string {
  const flat = text.toLowerCase().replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(flat).digest('hex').slice(0, 16);
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isOptionalText = (value: unknown): boolean => value === undefined || isText(value);
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

const WORK_MODES = ['remote', 'hybrid', 'onsite', 'unknown'];
const APPLY_HOWS = ['email', 'link', 'comment', 'message', 'unknown'];
const WHYS = ['score', 'elsewhere', 'limit'];

function isOpening(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    isOptionalText(value.role) &&
    isOptionalText(value.company) &&
    isOptionalText(value.location) &&
    isOptionalText(value.limit) &&
    (value.workMode === undefined || WORK_MODES.includes(value.workMode as string)) &&
    isText(value.applyHow) &&
    APPLY_HOWS.includes(value.applyHow) &&
    (value.emailRef === undefined || Number.isInteger(value.emailRef)) &&
    (value.linkRef === undefined || Number.isInteger(value.linkRef)) &&
    isOptionalText(value.commentText) &&
    typeof value.score === 'number' &&
    isText(value.summary) &&
    (value.met === undefined || isTextList(value.met)) &&
    (value.gaps === undefined || isTextList(value.gaps)) &&
    typeof value.fits === 'boolean' &&
    (value.why === undefined || WHYS.includes(value.why as string))
  );
}

function isVerdict(value: unknown): value is PostVerdict {
  if (!isRecord(value)) return false;
  if ('unscored' in value) return isText(value.unscored);
  return typeof value.job === 'boolean' && Array.isArray(value.openings) && value.openings.every(isOpening) && isText(value.provider) && isText(value.model);
}

/** The line as a post when it has the fields a post has, or undefined when it does not fit. */
function lineOf(value: unknown): PostLine | undefined {
  if (!isRecord(value)) return undefined;
  const author = value.author;
  const links = value.links;
  if (
    !isText(value.id) || value.id === '' ||
    !isText(value.url) ||
    !isText(value.search) ||
    !isRecord(author) || !isText(author.name) || !isOptionalText(author.headline) || !isOptionalText(author.url) ||
    !isText(value.age) ||
    !isOptionalText(value.postedAt) ||
    !isText(value.text) ||
    !isText(value.textHash) ||
    !isTextList(value.emails) ||
    !Array.isArray(links) || !links.every((link) => isRecord(link) && isText(link.value) && isOptionalText(link.text)) ||
    !isVerdict(value.verdict) ||
    !isOptionalText(value.resumeHash) ||
    !isTextList(value.queued) ||
    (value.dryRun !== undefined && typeof value.dryRun !== 'boolean') ||
    !isText(value.runId) ||
    !isText(value.at)
  ) {
    return undefined;
  }
  return value as unknown as PostLine;
}

/**
 * `data/linkedin-posts.jsonl`: every post a run read, one line per reading, the newest line of a post (or of a text) being its
 * state. Lines that do not parse or do not fit are left out with a warning that names only the line number.
 */
export class LinkedInPostsStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Every line, in the order written. */
  async readAll(): Promise<PostLine[]> {
    return readJsonl<PostLine>(this.path, (_line, lineNumber) => this.log.warn(`linkedin-posts: skipped a line that does not parse (line ${lineNumber})`), {
      read: lineOf,
      onMisfit: (lineNumber) => this.log.warn(`linkedin-posts: skipped a line that does not fit (line ${lineNumber})`),
    });
  }

  /** Each post's newest line, by the post's id. */
  async latestById(): Promise<Map<string, PostLine>> {
    const latest = new Map<string, PostLine>();
    for (const line of await this.readAll()) latest.set(line.id, line);
    return latest;
  }

  /** Each text's newest line, by its hash, so a post made again under another id is recognised. */
  async latestByTextHash(): Promise<Map<string, PostLine>> {
    const latest = new Map<string, PostLine>();
    for (const line of await this.readAll()) latest.set(line.textHash, line);
    return latest;
  }

  async append(line: PostLine): Promise<void> {
    await appendJsonl(this.path, line);
  }
}
