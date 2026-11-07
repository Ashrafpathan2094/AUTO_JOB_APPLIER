import type { Page } from 'playwright';
import { readApollo } from './apollo';
import { SELECTORS, TEXT, WELLFOUND_HOST } from './selectors';

export type WellfoundJobState = 'can_apply' | 'already_applied' | 'external_apply' | 'no_apply_button';

/** The job's own apply control: its place among the page's buttons and links, and what it is. */
export interface ApplyControl {
  index: number;
  kind: 'applied' | 'button' | 'link';
  /** For a link, the host it leads to. */
  host?: string;
}

/** The headings that start the parts of a job page about other jobs (seen 2026-11-07: "Similar jobs to ...", "Jobs at ..."). */
const OTHER_JOBS = /^(similar jobs|jobs at)\b/i;

/**
 * The job's own Apply (or Applied) control: the first visible button or link reading so inside the job's own part of the page
 * (else anywhere outside the navigation, header, and side columns, whose "Applied" link is about the account), before the
 * page's parts about other jobs, whose cards carry Apply buttons of their own. Only a button can say the job is applied to.
 * The index counts every button and link in the page. Undefined when there is none.
 */
export async function mainApplyControl(page: Page): Promise<ApplyControl | undefined> {
  // Runs in the browser: no named functions here (tsx rewrites them with a helper the page lacks).
  return page
    .evaluate(
      (arg) => {
        const apply = new RegExp(arg.apply.source, arg.apply.flags);
        const applied = new RegExp(arg.applied.source, arg.applied.flags);
        const otherJobs = new RegExp(arg.otherJobs.source, arg.otherJobs.flags);
        const scope: ParentNode = document.querySelector(arg.jobDetail) ?? document;
        const stop = Array.from(scope.querySelectorAll('h1, h2, h3, h4')).find((heading) => otherJobs.test((heading.textContent ?? '').trim()));
        const controls = Array.from(document.querySelectorAll('button, a'));
        for (let index = 0; index < controls.length; index += 1) {
          const el = controls[index];
          if (scope !== document && !(scope as Element).contains(el)) continue;
          if (el.closest(arg.landmarks)) continue;
          if (stop && stop.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) break;
          if (el.getClientRects().length === 0 || getComputedStyle(el).visibility === 'hidden') continue;
          const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
          const isButton = el.tagName === 'BUTTON' || el.getAttribute('role') === 'button';
          if (applied.test(text) && isButton) return { index, kind: 'applied' as const };
          if (!apply.test(text)) continue;
          if (el.tagName === 'A') {
            let host = '';
            try {
              host = new URL(el.getAttribute('href') ?? '', location.href).hostname.toLowerCase();
            } catch {
              host = '';
            }
            return { index, kind: 'link' as const, host };
          }
          return { index, kind: 'button' as const };
        }
        return undefined;
      },
      {
        apply: { source: TEXT.apply.source, flags: TEXT.apply.flags },
        applied: { source: TEXT.applied.source, flags: TEXT.applied.flags },
        otherJobs: { source: OTHER_JOBS.source, flags: OTHER_JOBS.flags },
        jobDetail: SELECTORS.jobDetail,
        landmarks: SELECTORS.landmarks,
      },
    )
    .catch(() => undefined);
}

/**
 * What the job page offers (spec section 6), and its description's markup from the page's own data (`JobListing:<id>`,
 * `descriptionHtml`, seen 2026-11-07). An Apply link to another host is a company-site job; a link within Wellfound, or a
 * button, can be applied to here.
 */
export async function readJobPage(page: Page, jobId: string): Promise<{ state: WellfoundJobState; descriptionHtml?: string }> {
  const listing = (await readApollo(page))[`JobListing:${jobId}`];
  const descriptionHtml = typeof listing?.descriptionHtml === 'string' && listing.descriptionHtml.trim() !== '' ? listing.descriptionHtml : undefined;
  const control = await mainApplyControl(page);
  const state: WellfoundJobState =
    control === undefined
      ? 'no_apply_button'
      : control.kind === 'applied'
        ? 'already_applied'
        : control.kind === 'link' && control.host !== WELLFOUND_HOST && !(control.host ?? '').endsWith(`.${WELLFOUND_HOST}`)
          ? 'external_apply'
          : 'can_apply';
  return { state, ...(descriptionHtml === undefined ? {} : { descriptionHtml }) };
}
