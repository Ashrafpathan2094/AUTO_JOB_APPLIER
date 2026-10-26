import type { Logger } from '../core/logger';
import { normalizeText } from '../core/question-key';
import type { QaRecord } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/**
 * What an answer says, whatever the option order: the chosen option texts for a choice question, the text otherwise. Two
 * records for one question key compare equal this way even when the drawer listed the options in another order.
 */
function answerContent(record: QaRecord): string {
  const { question, answer } = record;
  if (answer.optionIndexes) {
    return JSON.stringify(answer.optionIndexes.map((index) => normalizeText(question.options?.[index] ?? '')).sort());
  }
  return JSON.stringify(normalizeText(answer.text ?? ''));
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
   * key (a cached answer replayed and turned down) drops that cached answer too, so a later run asks again.
   */
  async latestByKey(): Promise<Map<string, QaRecord>> {
    const latest = new Map<string, QaRecord>();
    for (const record of await this.readAll()) {
      if (record.rejected) {
        const cached = latest.get(record.question.key);
        if (cached && answerContent(cached) === answerContent(record)) latest.delete(record.question.key);
        continue;
      }
      if (record.answer.source === 'cache') continue;
      const existing = latest.get(record.question.key);
      // Ties and unparseable timestamps keep the later record in the file.
      if (!existing || !(Date.parse(record.at) < Date.parse(existing.at))) {
        latest.set(record.question.key, record);
      }
    }
    return latest;
  }
}
