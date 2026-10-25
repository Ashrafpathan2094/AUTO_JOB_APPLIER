import type { Logger } from '../core/logger';
import type { ApplicationRecord, PortalId } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

export class ApplicationStore {
  constructor(
    private readonly path: string,
    private readonly log?: Logger,
  ) {}

  async append(record: ApplicationRecord): Promise<void> {
    await appendJsonl(this.path, record);
  }

  async readAll(): Promise<ApplicationRecord[]> {
    return readJsonl<ApplicationRecord>(this.path, (_line, lineNumber) =>
      this.log?.warn(`skipping malformed line ${lineNumber} in ${this.path}`),
    );
  }

  async appliedIds(portal: PortalId): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const record of await this.readAll()) {
      if (record.portal === portal && record.status === 'applied') ids.add(record.job.id);
    }
    return ids;
  }
}
