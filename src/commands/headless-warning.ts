import type { Logger } from '../core/logger';

export const HEADLESS_WARNING =
  'HEADLESS=true: Naukri refuses headless browsers (Access Denied) and you cannot log in without a window. Set HEADLESS=false.';

/** Naukri refuses a headless browser outright, and a login or a captcha needs a visible window as well, so a headless run is flagged up front. */
export function warnIfHeadless(headless: boolean, log: Logger): void {
  if (headless) log.warn(HEADLESS_WARNING);
}
