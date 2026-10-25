import type { Page } from 'playwright';
import { NAUKRI_URLS, SELECTORS, TEXT } from './selectors';

export class SessionLostError extends Error {
  /** `login` when Naukri redirected to its login page; `captcha` when a captcha needs a person to solve it. */
  readonly kind: 'login' | 'captcha';

  constructor(kind: 'login' | 'captcha' = 'login') {
    super(kind === 'captcha' ? 'naukri is showing a captcha' : 'naukri redirected to the login page');
    this.name = 'SessionLostError';
    this.kind = kind;
  }
}

export type JobPageState = 'already_applied' | 'external_apply' | 'no_apply_button' | 'can_apply';

async function firstVisible(page: Page, selector: string): Promise<boolean> {
  return page
    .locator(selector)
    .first()
    .isVisible()
    .catch(() => false);
}

export function isLoginRedirect(url: string): boolean {
  return url.toLowerCase().includes(NAUKRI_URLS.loginPath);
}

/** Counts visible matches rather than looking only at the first one, so a hidden token input cannot hide a visible challenge. */
export async function isCaptchaVisible(page: Page): Promise<boolean> {
  const visibleMatches = await page.locator(SELECTORS.captchaMarker).filter({ visible: true }).count().catch(() => 0);
  return visibleMatches > 0;
}

export async function isApplySuccessVisible(page: Page): Promise<boolean> {
  const marker = page.locator(SELECTORS.applySuccessMarker).first();
  if (!(await marker.isVisible().catch(() => false))) return false;
  const text = await marker.innerText().catch(() => '');
  return TEXT.applySuccess.test(text);
}

export async function detectJobPageState(page: Page): Promise<JobPageState> {
  if (await firstVisible(page, SELECTORS.alreadyAppliedMarker)) return 'already_applied';
  if (await firstVisible(page, SELECTORS.externalApplyButton)) return 'external_apply';
  const apply = page.locator(SELECTORS.applyButton).first();
  if (!(await apply.isVisible().catch(() => false))) return 'no_apply_button';
  const label = (await apply.innerText().catch(() => '')).trim();
  if (TEXT.externalApply.test(label)) return 'external_apply';
  if (TEXT.alreadyApplied.test(label)) return 'already_applied';
  return 'can_apply';
}
