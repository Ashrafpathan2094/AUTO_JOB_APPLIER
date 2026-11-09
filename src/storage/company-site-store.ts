import type { Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/** The file in the data folder that keeps every company-site open. */
export const COMPANY_SITE_FILE = 'company-site-opens.jsonl';

/**
 * What came of opening a company-site job on its own site, that is, pressing the site's own "Apply on company site":
 * - `marked`: the site now shows the job as applied. Naukri does (seen 2026-11-08: the job page reads Applied and the job joins
 *   its list of applications, so it counts toward Naukri's daily limit).
 * - `opened`: the button was pressed and the company's page opened, but the site does not show the job as applied (Indeed,
 *   seen 2026-11-08).
 * - `already_applied`: the site showed the job as applied already, so nothing was pressed.
 * - `no_button`: the page had no company-site button (the posting closed, or the page changed).
 * - `failed`: something went wrong; `detail` says what.
 */
export type CompanySiteResult = 'marked' | 'opened' | 'already_applied' | 'no_button' | 'failed';

export const COMPANY_SITE_RESULTS: readonly CompanySiteResult[] = ['marked', 'opened', 'already_applied', 'no_button', 'failed'];

/** The longest company-page address kept (`CompanySiteOpen.companyUrl`); a longer one is not kept at all, never cut short. */
export const COMPANY_URL_MAX_CHARS = 2000;

/** One company-site job opened on its site, a line of `data/company-site-opens.jsonl`. */
export interface CompanySiteOpen {
  /** `<site>:<jobId>`, the id of the job's records. */
  applicationId: string;
  portal: PortalId;
  jobId: string;
  /** The job's jobGroupKey (core/job-group): its site, title, and company. */
  groupKey: string;
  result: CompanySiteResult;
  /** What went wrong, for `failed`; what the page showed, for `no_button`. */
  detail?: string;
  /**
   * The address of the company's page the press opened, as the tab it opened in reported it once loaded (the tab's own address;
   * nothing is read from any page). Kept only when it is an https address off the job site, of at most COMPANY_URL_MAX_CHARS
   * characters. Once pressed, Naukri's job page shows only its Applied mark and no longer links to the company's page (seen
   * 2026-11-08), so this is the owner's way back to it. Left out when no such page opened, and on lines written before it was kept.
   */
  companyUrl?: string;
  runId: string;
  at: string;
}

const PORTALS: ReadonlySet<string> = new Set(['naukri', 'indeed', 'wellfound']);
const RESULTS: ReadonlySet<string> = new Set(COMPANY_SITE_RESULTS);

function isOpen(value: unknown): value is CompanySiteOpen {
  if (value === null || typeof value !== 'object') return false;
  const line = value as Record<string, unknown>;
  return (
    typeof line.applicationId === 'string' &&
    typeof line.portal === 'string' &&
    PORTALS.has(line.portal) &&
    typeof line.jobId === 'string' &&
    typeof line.groupKey === 'string' &&
    typeof line.result === 'string' &&
    RESULTS.has(line.result) &&
    (line.companyUrl === undefined || typeof line.companyUrl === 'string') &&
    typeof line.runId === 'string' &&
    typeof line.at === 'string'
  );
}

/** `data/company-site-opens.jsonl`: each time the tool opened a company-site job on its own site, and what came of it. */
export class CompanySiteStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Every open, in the order made; lines that do not parse or do not fit are left out with a warning. */
  async readAll(): Promise<CompanySiteOpen[]> {
    const lines = await readJsonl<unknown>(this.path, (_line, lineNumber) =>
      this.log.warn(`company-site-opens: skipped a line that does not parse (line ${lineNumber})`),
    );
    const opens: CompanySiteOpen[] = [];
    lines.forEach((line, index) => {
      if (isOpen(line)) opens.push(line);
      else this.log.warn(`company-site-opens: skipped a line that does not fit (line ${index + 1})`);
    });
    return opens;
  }

  async append(open: CompanySiteOpen): Promise<void> {
    await appendJsonl(this.path, open);
  }
}
