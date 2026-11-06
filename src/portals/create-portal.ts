import type { Config } from '../config/env';
import type { Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import { IndeedPortal } from './indeed/indeed-portal';
import { NaukriPortal } from './naukri/naukri-portal';
import type { Portal } from './portal';
import { siteInfo } from './sites';

/** What every portal needs: the settings, a log, and a way to wait for the person at the browser. */
export interface PortalDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
}

/** The portal of one site. A site without a module yet (Wellfound) says so. */
export function createPortal(site: PortalId, deps: PortalDeps): Portal {
  if (site === 'naukri') return new NaukriPortal(deps);
  if (site === 'indeed') return new IndeedPortal(deps);
  throw new Error(`${siteInfo(site).name} is not built yet.`);
}
