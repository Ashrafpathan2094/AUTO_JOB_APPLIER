import type { Logger } from '../core/logger';
import type { QaRecord } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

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

  async latestByKey(): Promise<Map<string, QaRecord>> {
    const latest = new Map<string, QaRecord>();
    for (const record of await this.readAll()) {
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
