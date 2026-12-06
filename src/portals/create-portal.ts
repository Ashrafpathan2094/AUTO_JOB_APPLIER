import type { WriteNote } from '../answering/note-writer';
import type { Config } from '../config/env';
import type { Profile } from '../config/profile';
import type { ResumeText } from '../config/resume';
import type { Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import type { MatchJob } from '../matching/job-matcher';
import { IndeedPortal } from './indeed/indeed-portal';
import { LinkedInPortal } from './linkedin/linkedin-portal';
import { NaukriPortal } from './naukri/naukri-portal';
import type { Portal } from './portal';
import { siteInfo } from './sites';
import { WellfoundPortal } from './wellfound/wellfound-portal';

/**
 * What a portal needs: the settings, a log, a way to wait for the person at the browser, and the profile (with the resume
 * text when there is one), from which Indeed's contact and experience steps are filled. Naukri's portal ignores the last two.
 */
export interface PortalDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
  profile: Profile;
  resume?: ResumeText;
  /** Writes the note for an open question in Wellfound's panel. Only Wellfound's portal reads it. */
  writeNote?: WriteNote;
  /** Scores a job before its Apply click (AI_MATCH_JOBS); left out, no job is scored. */
  matchJob?: MatchJob;
  /**
   * Scores a company-site job, pressing nothing to do so (AI_MATCH_COMPANY_SITE_JOBS), within the run's own limit; its verdict
   * never decides an application. Left out, no company-site job is scored.
   */
  scoreCompanySite?: MatchJob;
}

/** The portal of one site. A site without a module says so. */
export function createPortal(site: PortalId, deps: PortalDeps): Portal {
  if (site === 'naukri') return new NaukriPortal(deps);
  if (site === 'indeed') return new IndeedPortal(deps);
  if (site === 'wellfound') return new WellfoundPortal(deps);
  if (site === 'linkedin') return new LinkedInPortal(deps);
  throw new Error(`${siteInfo(site).name} is not built yet.`);
}
