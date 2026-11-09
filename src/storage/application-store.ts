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

  /**
   * The ids of the jobs a run must not try again: those applied to, and those that failed after their Apply click
   * (`submitAttempted`). Such a job may have been submitted, so it is left for the person to check instead of retried.
   */
  async appliedIds(portal: PortalId): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const record of await this.readAll()) {
      if (record.portal !== portal) continue;
      const unknownAfterApply = record.status === 'failed' && record.submitAttempted === true;
      if (record.status === 'applied' || unknownAfterApply) ids.add(record.job.id);
    }
    return ids;
  }

  /** Every job the ledger has a record of, whatever became of it. */
  async recordedIds(portal: PortalId): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const record of await this.readAll()) if (record.portal === portal) ids.add(record.job.id);
    return ids;
  }

  /**
   * How many jobs per company (name in lower case) have been applied to, or left unknown after their Apply click, across
   * every run. The newest record of each job counts, so a job seen in several runs is counted once.
   */
  async appliedCountsByCompany(portal: PortalId): Promise<Map<string, number>> {
    const latest = new Map<string, ApplicationRecord>();
    for (const record of await this.readAll()) if (record.portal === portal) latest.set(record.job.id, record);
    const counts = new Map<string, number>();
    for (const record of latest.values()) {
      const unknownAfterApply = record.status === 'failed' && record.submitAttempted === true;
      if (record.status !== 'applied' && !unknownAfterApply) continue;
      const key = record.job.company.trim().toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  /**
   * The applications part of the daily counts a run starts its daily limit from (see `countAppliedByDay`), over every record in
   * the file. The run adds its site's company-site opens that the site took as applications (`marked`).
   */
  async appliedCountsByDay(portal: PortalId, dayOf: (iso: string) => string): Promise<Map<string, number>> {
    return countAppliedByDay(await this.readAll(), portal, dayOf);
  }
}

/**
 * How many jobs of a site have been applied to, or left unknown after their Apply click, on each day: `dayOf` turns a record's
 * finish time into its day, by the site's own calendar. The newest record of each job (the last in the file) counts, so a job
 * is counted once, and a dry run submits nothing, so its records do not count. A run seeds its daily limit from this plus its
 * site's `marked` company-site opens of the day (a press of the site's button that the site took as an application), and the
 * dashboard's "today" count (dashboard/aggregate.ts todayBySite) adds the same opens, so the two always agree.
 */
export function countAppliedByDay(records: readonly ApplicationRecord[], portal: PortalId, dayOf: (iso: string) => string): Map<string, number> {
  const latest = new Map<string, ApplicationRecord>();
  for (const record of records) if (record.portal === portal) latest.set(record.job.id, record);
  const counts = new Map<string, number>();
  for (const record of latest.values()) {
    const unknownAfterApply = record.status === 'failed' && record.submitAttempted === true;
    if (record.dryRun || (record.status !== 'applied' && !unknownAfterApply)) continue;
    const day = dayOf(record.finishedAt);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return counts;
}
