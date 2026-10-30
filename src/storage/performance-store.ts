import { isRecord } from '../core/json-fields';
import type { Logger } from '../core/logger';
import type { PerformanceSnapshot } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/** How the profile is doing on Naukri (`naukri-performance.jsonl`), one line per sync. */
export class PerformanceStore {
  constructor(
    private readonly path: string,
    private readonly log?: Logger,
  ) {}

  async append(snapshot: PerformanceSnapshot): Promise<void> {
    await appendJsonl(this.path, snapshot);
  }

  /** Every snapshot, oldest first. Lines without a sync time are left out. */
  async readAll(): Promise<PerformanceSnapshot[]> {
    const all = await readJsonl<unknown>(this.path, (_line, lineNumber) =>
      this.log?.warn(`skipping malformed line ${lineNumber} in ${this.path}`),
    );
    const valid = all.filter((value): value is PerformanceSnapshot => isRecord(value) && typeof value.syncedAt === 'string');
    if (valid.length < all.length) this.log?.warn(`skipping ${all.length - valid.length} unusable snapshots in ${this.path}`);
    return valid;
  }

  /**
   * The newest snapshot and the one before it, for what changed since the last sync. Either is undefined when there are
   * fewer snapshots than that. The file is only ever appended to, so the last line is the newest.
   */
  async latestTwo(): Promise<{ latest: PerformanceSnapshot | undefined; previous: PerformanceSnapshot | undefined }> {
    const all = await this.readAll();
    return { latest: all.at(-1), previous: all.at(-2) };
  }
}
