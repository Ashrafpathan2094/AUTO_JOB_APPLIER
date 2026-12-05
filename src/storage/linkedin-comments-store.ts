import type { Logger } from '../core/logger';
import { indiaDay } from '../portals/sites';
import { appendJsonl, readJsonl } from './jsonl';

/** The file in the data folder that keeps every comment a posts run made, or tried to make, one line each. */
export const LINKEDIN_COMMENTS_FILE = 'linkedin-comments.jsonl';

/** What a comment came to: seen under the post, sent but not seen, or why none went. */
export const COMMENT_RESULTS = ['commented', 'unverified', 'not_found', 'no_box', 'failed'] as const;
export type CommentResult = (typeof COMMENT_RESULTS)[number];

/** The results that count as a comment made: toward the caps, and against making the same one again. */
export const MADE_RESULTS: ReadonlySet<CommentResult> = new Set<CommentResult>(['commented', 'unverified']);

/** One comment a run made or tried to make. */
export interface CommentLine {
  postId: string;
  /** The post's `textHash`, so the same text posted again under another id is recognised. */
  textHash: string;
  /** The search line that found the post. */
  search: string;
  /** The words written. */
  text: string;
  result: CommentResult;
  detail?: string;
  runId: string;
  at: string;
}

/** What the comment step answers: a result, or that a stop was asked for before the submit press (nothing is recorded then). */
export type CommentOutcome = { result: CommentResult; detail?: string } | { result: 'stopped' };

const isText = (value: unknown): value is string => typeof value === 'string';

/** The line as a comment when it has the fields of one, or undefined when it does not fit. */
function lineOf(value: unknown): CommentLine | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const line = value as Record<string, unknown>;
  if (
    !isText(line.postId) || line.postId === '' ||
    !isText(line.textHash) ||
    !isText(line.search) ||
    !isText(line.text) ||
    !isText(line.result) || !(COMMENT_RESULTS as readonly string[]).includes(line.result) ||
    (line.detail !== undefined && !isText(line.detail)) ||
    !isText(line.runId) ||
    !isText(line.at)
  ) {
    return undefined;
  }
  return line as unknown as CommentLine;
}

/**
 * `data/linkedin-comments.jsonl`: every comment a posts run made or tried to make, one line each, the newest line of a post (or of
 * a text) being its state. Lines that do not parse or do not fit are left out with a warning that names only the line number.
 */
export class LinkedInCommentsStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Every line, in the order written. */
  async readAll(): Promise<CommentLine[]> {
    return readJsonl<CommentLine>(this.path, (_line, lineNumber) => this.log.warn(`linkedin-comments: skipped a line that does not parse (line ${lineNumber})`), {
      read: lineOf,
      onMisfit: (lineNumber) => this.log.warn(`linkedin-comments: skipped a line that does not fit (line ${lineNumber})`),
    });
  }

  /** Each post's newest line, by the post's id. */
  async latestByPost(): Promise<Map<string, CommentLine>> {
    const latest = new Map<string, CommentLine>();
    for (const line of await this.readAll()) latest.set(line.postId, line);
    return latest;
  }

  /** Each text's newest line, by its hash, so a post made again under another id is recognised. */
  async latestByTextHash(): Promise<Map<string, CommentLine>> {
    const latest = new Map<string, CommentLine>();
    for (const line of await this.readAll()) latest.set(line.textHash, line);
    return latest;
  }

  /** How many comments were made (seen or sent) on the India day `day` (`YYYY-MM-DD`). Reads the whole file, which is small. */
  async countMadeOnDay(day: string): Promise<number> {
    return (await this.readAll()).filter((line) => MADE_RESULTS.has(line.result) && indiaDay(line.at) === day).length;
  }

  async append(line: CommentLine): Promise<void> {
    await appendJsonl(this.path, line);
  }
}
