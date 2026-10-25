import type { Logger } from '../core/logger';

export const HEADLESS_WARNING = 'HEADLESS=true: you cannot log in manually in a headless browser. Set HEADLESS=false for the first login.';

/** A login, or a captcha Naukri shows mid-run, can only be dealt with in a visible browser, so a headless run is flagged up front. */
export function warnIfHeadless(headless: boolean, log: Logger): void {
  if (headless) log.warn(HEADLESS_WARNING);
}
