import type { PortalId } from '../core/types';
import { NaukriPortal, type NaukriPortalDeps } from './naukri/naukri-portal';
import type { Portal } from './portal';
import { siteInfo } from './sites';

/** The portal of one site. Indeed's arrives with its own module; until then, asking for it says so. */
export function createPortal(site: PortalId, deps: NaukriPortalDeps): Portal {
  if (site === 'naukri') return new NaukriPortal(deps);
  throw new Error(`${siteInfo(site).name} is not built yet.`);
}
