import type { Logger } from '../core/logger';
import { answerFingerprint, siblingKey } from '../core/question-key';
import type { QaRecord } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/** The key of an answer the owner flagged as wrong: the application it was given to, and the question. */
export const flaggedAnswerKey = (applicationId: string, questionKey: string): string => `${applicationId}|${questionKey}`;

const contentOf = (record: QaRecord): string => answerFingerprint(record.question, record.answer);

/**
 * What the flagged answers said, by question key. `excluded` holds the flagged `applicationId|questionKey` pairs. An answer
 * the cache gave back is recorded as a cache answer, so flagging it must also stop the answer it was copied from: the
 * cache refuses any answer to that question that says what a flagged one said.
 */
export function flaggedContents(records: readonly QaRecord[], excluded: ReadonlySet<string>): Map<string, Set<string>> {
  const flagged = new Map<string, Set<string>>();
  if (excluded.size === 0) return flagged;
  for (const record of records) {
    if (!excluded.has(flaggedAnswerKey(record.applicationId, record.question.key))) continue;
    const contents = flagged.get(record.question.key) ?? new Set<string>();
    contents.add(contentOf(record));
    flagged.set(record.question.key, contents);
  }
  return flagged;
}

export class QaStore {
  constructor(
    private readonly path: string,
    private readonly log?: Logger,
  ) {}

  async append(record: QaRecord): Promise<void> {
    await appendJsonl(this.path, record);
  }

  async readAll(): Promise<QaRecord[]> {
    return readJsonl<QaRecord>(this.path, (_line, lineNumber) =>
      this.log?.warn(`skipping malformed line ${lineNumber} in ${this.path}`),
    );
  }

  async forApplication(applicationId: string): Promise<QaRecord[]> {
    return (await this.readAll()).filter((r) => r.applicationId === applicationId);
  }

  /**
   * The latest answer for each question key, for the answer cache. Answers that came from the cache are left out, and so
   * are rejected ones, which the portal would not take. A rejected answer that says the same as the cached answer for its
   * key (a cached answer replayed and turned down) drops that cached answer too, so a later run asks again; so does the
   * cached answer under the other of the number and text types for the same wording, which the cache would serve instead.
   *
   * `excluded` is the set of `applicationId|questionKey` pairs the owner flagged as wrong. Those answers are left out, and
   * so is any other answer to the same question that says the same (see `flaggedContents`), so the next application asks
   * the AI or the person again.
   */
  async latestByKey(excluded?: ReadonlySet<string>): Promise<Map<string, QaRecord>> {
    const records = await this.readAll();
    const flagged = flaggedContents(records, excluded ?? new Set());
    const latest = new Map<string, QaRecord>();
    for (const record of records) {
      if (record.rejected) {
        const sibling = siblingKey(record.question);
        for (const key of sibling === undefined ? [record.question.key] : [record.question.key, sibling]) {
          const cached = latest.get(key);
          if (cached && contentOf(cached) === contentOf(record)) latest.delete(key);
        }
        continue;
      }
      if (record.answer.source === 'cache') continue;
      if (flagged.get(record.question.key)?.has(contentOf(record))) continue;
      const existing = latest.get(record.question.key);
      // Ties and unparseable timestamps keep the later record in the file.
      if (!existing || !(Date.parse(record.at) < Date.parse(existing.at))) {
        latest.set(record.question.key, record);
      }
    }
    return latest;
  }

  /** What the flagged answers said, by question key: the cache refuses an answer that says the same. See `flaggedContents`. */
  async flaggedAnswers(excluded: ReadonlySet<string>): Promise<Map<string, Set<string>>> {
    return flaggedContents(await this.readAll(), excluded);
  }
}
