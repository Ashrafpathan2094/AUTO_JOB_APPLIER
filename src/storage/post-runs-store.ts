import type { Logger } from '../core/logger';
import { appendJsonl, readJsonl } from './jsonl';

/** The file in the data folder that keeps when each LinkedIn posts run started and finished, and its counts. */
export const POST_RUNS_FILE = 'linkedin-post-runs.jsonl';

/** One event of a posts run: the line written when it starts, and the line written when it ends. */
export type PostRunLine =
  | { runId: string; event: 'started'; at: string; searches: string[]; date: string; dryRun: boolean; sendEmails: boolean; comments: boolean }
  | {
      runId: string;
      event: 'finished';
      at: string;
      /**
       * `short` is the posts kept unscored for being short; `unscored` is only the posts the AI could not score; `commentAsked` is
       * the posts with a fitting opening that asks for a comment, and `commented` the comments made.
       */
      counts: {
        read: number;
        new: number;
        scored: number;
        jobs: number;
        fit: number;
        withAddress: number;
        queued: number;
        sent: number;
        unscored: number;
        short: number;
        commentAsked: number;
        commented: number;
      };
      /** Why the run stopped before its searches were done, if it did. */
      stoppedBecause?: string;
      login: 'ok' | 'needed' | 'check';
    };

const isText = (value: unknown): value is string => typeof value === 'string';
const COUNT_KEYS = ['read', 'new', 'scored', 'jobs', 'fit', 'withAddress', 'queued', 'sent', 'unscored'];

/** The line as a run event when it has the fields of one, or undefined when it does not fit. */
function lineOf(value: unknown): PostRunLine | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const line = value as Record<string, unknown>;
  if (!isText(line.runId) || line.runId === '' || !isText(line.at)) return undefined;
  if (line.event === 'started') {
    const fits =
      Array.isArray(line.searches) && line.searches.every(isText) && isText(line.date) && typeof line.dryRun === 'boolean' && typeof line.sendEmails === 'boolean' &&
      // A started line written before comments existed has no `comments`; it reads as false.
      (line.comments === undefined || typeof line.comments === 'boolean');
    return fits ? ({ comments: false, ...line } as unknown as PostRunLine) : undefined;
  }
  if (line.event === 'finished') {
    const counts = line.counts;
    const fits =
      counts !== null &&
      typeof counts === 'object' &&
      COUNT_KEYS.every((key) => typeof (counts as Record<string, unknown>)[key] === 'number') &&
      // A finished line written before short posts were counted has no `short`; it reads as none.
      ((counts as Record<string, unknown>).short === undefined || typeof (counts as Record<string, unknown>).short === 'number') &&
      // Nor do the lines written before comments have `commentAsked` or `commented`; they read as 0.
      ((counts as Record<string, unknown>).commentAsked === undefined || typeof (counts as Record<string, unknown>).commentAsked === 'number') &&
      ((counts as Record<string, unknown>).commented === undefined || typeof (counts as Record<string, unknown>).commented === 'number') &&
      (line.stoppedBecause === undefined || isText(line.stoppedBecause)) &&
      (line.login === 'ok' || line.login === 'needed' || line.login === 'check');
    if (!fits) return undefined;
    return { ...line, counts: { short: 0, commentAsked: 0, commented: 0, ...(counts as object) } } as unknown as PostRunLine;
  }
  return undefined;
}

/** `data/linkedin-post-runs.jsonl`: one line when a posts run starts and one when it finishes. */
export class PostRunsStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Every line, in the order written; a line that does not parse or fit is left out with a warning that names only its number. */
  async readAll(): Promise<PostRunLine[]> {
    return readJsonl<PostRunLine>(this.path, (_line, lineNumber) => this.log.warn(`linkedin-post-runs: skipped a line that does not parse (line ${lineNumber})`), {
      read: lineOf,
      onMisfit: (lineNumber) => this.log.warn(`linkedin-post-runs: skipped a line that does not fit (line ${lineNumber})`),
    });
  }

  /**
   * The newest run that finished: its finished line and its started line, if that was kept. A run still going, or a newer one
   * with no finished line, does not hide it. Null when no run has finished.
   */
  async latestFinished(): Promise<{ started?: PostRunLine; finished: PostRunLine } | null> {
    const lines = await this.readAll();
    const finished = [...lines].reverse().find((line) => line.event === 'finished');
    if (finished === undefined) return null;
    const started = lines.find((line) => line.runId === finished.runId && line.event === 'started');
    return { ...(started ? { started } : {}), finished };
  }

  async append(line: PostRunLine): Promise<void> {
    await appendJsonl(this.path, line);
  }
}
