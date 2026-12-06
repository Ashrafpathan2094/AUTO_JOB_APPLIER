import { join } from 'node:path';
import type { Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/** The file in the data folder that keeps every profile refresh (`npm run refresh`). */
export const PROFILE_REFRESH_FILE = 'profile-refresh.jsonl';

/**
 * What came of refreshing one site's profile:
 * - `refreshed`: the site recorded the profile as changed (Naukri: its `mod_dt` moved after the headline was saved).
 * - `visited`: the site was opened while logged in, which it counts as activity, and its settings were read (Indeed and
 *   Wellfound, whose profiles are not edited; Naukri too when NAUKRI_REFRESH_HEADLINE is off).
 * - `unchanged`: the headline was saved but Naukri's `mod_dt` did not move.
 * - `login_needed`: the saved login has expired; `npm run check-login` (or its site's form) puts it right.
 * - `check_shown`: the site showed a check a person has to pass; nothing was done.
 * - `busy`: a run of the site was going, or its saved browser was open elsewhere; the next refresh tries again.
 * - `failed`: something went wrong; `detail` says what.
 */
export type RefreshResult = 'refreshed' | 'visited' | 'unchanged' | 'login_needed' | 'check_shown' | 'busy' | 'failed';

export const REFRESH_RESULTS: readonly RefreshResult[] = ['refreshed', 'visited', 'unchanged', 'login_needed', 'check_shown', 'busy', 'failed'];

/** What Naukri showed during a refresh. Nothing personal: the headline's text is never kept, only what was done to it. */
export interface NaukriRefreshFacts {
  /** The profile's last change as Naukri gave it before the refresh and after it, India time as `YYYY-MM-DD HH:MM:SS`. */
  modifiedBefore?: string;
  modifiedAfter?: string;
  /** What was done to the resume headline: a full stop added at its end, the one added before taken away, or nothing. */
  headline?: 'added_full_stop' | 'removed_full_stop' | 'saved_as_is' | 'not_changed';
  /**
   * Which of the profile page's two layouts Naukri served, once the refresh found its headline section: `old` (the one the
   * refresh was built on) or `new` (the redesigned one, seen from 2026-11-20). Absent when neither showed, or nothing was edited.
   */
  profileLayout?: 'old' | 'new';
  /** The counters the profile page's own reply carries: appearances in recruiters' searches, and profile views. */
  searchAppearances?: number;
  profileViews?: number;
  /** Whether a profile-performance snapshot (the sync's search-appearance figures) was recorded with this refresh. */
  performanceRecorded?: boolean;
}

/** What Indeed's profile page showed: the label of its "Sourcing status" control, and whether it reads as searchable. */
export interface IndeedRefreshFacts {
  sourcingStatus?: string;
  employersCanFindYou?: boolean;
}

/** What Wellfound showed: when it recorded the visit, the job-search status, and the profile steps it still asks for. */
export interface WellfoundRefreshFacts {
  /** When Wellfound recorded the person as last active, as ISO text (its `lastActive`, epoch seconds). */
  lastActive?: string;
  /** The job-search status as the page words it, such as "Open to offers" or "Ready to interview". */
  status?: string;
  /** False when the status hides the profile from recruiters (Closed, Not looking). */
  visibleToRecruiters?: boolean;
  /** How many profile-completeness steps Wellfound still lists. */
  pendingProfileSteps?: number;
}

/** One site's refresh, a line of `data/profile-refresh.jsonl`. */
export interface ProfileRefreshRecord {
  /** When the refresh of this site ended, as ISO text. */
  at: string;
  site: PortalId;
  result: RefreshResult;
  /** One line on what went wrong, or on what the site showed. Never holds personal values. */
  detail?: string;
  naukri?: NaukriRefreshFacts;
  indeed?: IndeedRefreshFacts;
  wellfound?: WellfoundRefreshFacts;
}

/** The sites that have a profile refresh. LinkedIn has none, so a line naming it is not a refresh record. */
const SITES: ReadonlySet<string> = new Set(['naukri', 'indeed', 'wellfound']);
const RESULTS: ReadonlySet<string> = new Set(REFRESH_RESULTS);

function isRecord(value: unknown): value is ProfileRefreshRecord {
  if (value === null || typeof value !== 'object') return false;
  const line = value as Record<string, unknown>;
  return (
    typeof line.at === 'string' &&
    typeof line.site === 'string' &&
    SITES.has(line.site) &&
    typeof line.result === 'string' &&
    RESULTS.has(line.result)
  );
}

export interface ProfileRefreshStore {
  append(record: ProfileRefreshRecord): Promise<void>;
  /** Every readable line, oldest first. A line that cannot be read is skipped. */
  readAll(): Promise<ProfileRefreshRecord[]>;
}

export function createProfileRefreshStore(dataDir: string, log?: Logger): ProfileRefreshStore {
  const path = join(dataDir, PROFILE_REFRESH_FILE);
  return {
    append: (record) => appendJsonl(path, record),
    async readAll() {
      const lines = await readJsonl<unknown>(path, (_line, number) => log?.warn(`${PROFILE_REFRESH_FILE}: line ${number} could not be read, skipping it`));
      return lines.filter(isRecord);
    },
  };
}
