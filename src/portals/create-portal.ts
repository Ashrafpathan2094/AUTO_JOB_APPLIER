import type { Config } from '../config/env';
import type { Profile } from '../config/profile';
import type { ResumeText } from '../config/resume';
import type { Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import { IndeedPortal } from './indeed/indeed-portal';
import { NaukriPortal } from './naukri/naukri-portal';
import type { Portal } from './portal';
import { siteInfo } from './sites';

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
}

/** The portal of one site. A site without a module yet (Wellfound) says so. */
export function createPortal(site: PortalId, deps: PortalDeps): Portal {
  if (site === 'naukri') return new NaukriPortal(deps);
  if (site === 'indeed') return new IndeedPortal(deps);
  throw new Error(`${siteInfo(site).name} is not built yet.`);
}
