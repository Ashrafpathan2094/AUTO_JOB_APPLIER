import type { Page } from 'playwright';
import { withNameHelper } from '../../core/page-callback';
import type { JobRef } from '../../core/types';
import { LINKEDIN_JOB_TEXT, LINKEDIN_JOBS } from './selectors';

/** What a job page offers: the state apply() decides by. */
export type LinkedInJobState = 'can_apply' | 'already_applied' | 'external_apply' | 'closed' | 'no_apply_button';

/** The most of a description's markup that is kept for its links and addresses. */
const MAX_DESCRIPTION_CHARS = 200_000;
/** The most of a job page's top lines that are kept to look for an applied or closed mark. */
const MAX_TOP_LINES = 40;
/** The longest limit message kept, cut to one line. */
const MAX_LIMIT_CHARS = 160;

/** What one read of a job page found. Nothing in it is a contact detail of the owner's. */
export interface JobPageRead {
  /** A visible `Easy Apply to this job` button. */
  easyApplyVisible: boolean;
  /** A visible control labelled "Apply on company website", or any visible Apply control that is not Easy Apply. */
  externalApplyVisible: boolean;
  /** The page's lines above "About the job" (or its first lines when there is no such heading), for the applied and closed marks. */
  topLines: string[];
  /** The description as HTML, from the text box after the "About the job" heading; undefined when the page holds none. */
  descriptionHtml?: string;
  /** The top card's links that read as a work mode or a job type, and its line of counts. */
  workMode?: string;
  employmentType?: string;
  /** The applicant count's own line (`Over 100 applicants`), for applicantCount() to parse. */
  applicantLine?: string;
  /** The limit message when the page shows LinkedIn's daily-limit wording, cut to one line. */
  limitMessage?: string;
}

/**
 * Reads the job page that is open, in one pass in the page: the apply controls, the top lines, the description's HTML, the top
 * card's work mode and job type, and the limit message if the wording shows anywhere. The read never throws: a page it cannot
 * read gives a page with no apply control and no lines.
 */
export async function readJobPage(page: Page): Promise<JobPageRead> {
  const empty: JobPageRead = { easyApplyVisible: false, externalApplyVisible: false, topLines: [] };
  // The callback below runs in the browser. withNameHelper gives it the `__name` helper tsx's compile step expects.
  const read = await page
    .evaluate(
      withNameHelper((arg: {
        easyApply: string;
        companyWebsite: string;
        textBox: string;
        heading: string;
        applyControl: { source: string; flags: string };
        workModes: { source: string; flags: string };
        jobTypes: { source: string; flags: string };
        limit: { source: string; flags: string };
        maxDescription: number;
        maxLines: number;
        maxLimit: number;
      }) => {
        const clean = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim();
        const visible = (el: Element): boolean => {
          if (el.getClientRects().length === 0) return false;
          const style = getComputedStyle(el);
          return style.visibility !== 'hidden' && style.display !== 'none';
        };
        const applyControl = new RegExp(arg.applyControl.source, arg.applyControl.flags);
        const workModes = new RegExp(arg.workModes.source, arg.workModes.flags);
        const jobTypes = new RegExp(arg.jobTypes.source, arg.jobTypes.flags);
        const limit = new RegExp(arg.limit.source, arg.limit.flags);
        const main = document.querySelector('main') ?? document.body;

        const easyApplyVisible = Array.from(document.querySelectorAll(arg.easyApply)).some(visible);
        const labelled = Array.from(main.querySelectorAll('button, a')).filter(visible);
        const externalApplyVisible =
          Array.from(document.querySelectorAll(arg.companyWebsite)).some(visible) ||
          labelled.some((el) => {
            const name = clean(el.getAttribute('aria-label') ?? el.textContent);
            return applyControl.test(name) && !/^easy apply\b/i.test(name);
          });

        const headings = Array.from(main.querySelectorAll(arg.heading));
        const about = headings.find((el) => /^about the job$/i.test(clean(el.textContent)));
        const boxes = Array.from(main.querySelectorAll(arg.textBox));
        let box: Element | undefined;
        if (about) box = boxes.find((el) => (about.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
        if (!box) box = boxes[0];

        const lines = (main as HTMLElement).innerText.split(/\n/).map((line) => clean(line)).filter((line) => line !== '');
        const aboutAt = lines.findIndex((line) => /^about the job$/i.test(line));
        // The lines that hold the job's title or its company are never read for a mark: "Applied Scientist" is a title, and
        // "Applied Materials" a company. They are named by the page's own title ("<Title> | <Company> | LinkedIn") and the company link.
        const owners = document.title.split('|').map((part) => clean(part).toLowerCase()).filter((part) => part !== '');
        for (const link of Array.from(document.querySelectorAll('a[aria-label^="Company,"]'))) owners.push(clean(link.textContent).toLowerCase());
        const topLines = lines.slice(0, aboutAt > 0 ? Math.min(aboutAt, arg.maxLines) : arg.maxLines).filter((line) => !owners.includes(line.toLowerCase()));

        const names = labelled.map((el) => clean(el.textContent));
        // The limit message is looked for in the lines above "About the job" (when the heading is there) and in alert, status, and
        // dialog regions, never inside a description's text box: a description that talks about a limit on applications is not a message.
        const outside = (el: Element): boolean => el.closest(arg.textBox) === null;
        const regions = Array.from(document.querySelectorAll('[role="alert"], [role="status"], dialog[open]')).filter(outside);
        const candidates = [...(aboutAt > 0 ? topLines : []), ...regions.map((region) => clean((region as HTMLElement).innerText))];
        const hit = candidates.find((text) => limit.test(text));
        let limitMessage: string | undefined;
        if (hit !== undefined) {
          const limitAt = hit.search(limit);
          const before = hit.slice(Math.max(0, limitAt - 80), limitAt);
          const sentenceStart = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! ')) + 1;
          limitMessage = hit.slice(Math.max(0, limitAt - 80) + sentenceStart, limitAt + arg.maxLimit).trim().slice(0, arg.maxLimit);
        }
        return {
          easyApplyVisible,
          externalApplyVisible,
          topLines,
          descriptionHtml: box ? box.innerHTML.slice(0, arg.maxDescription) : undefined,
          workMode: names.find((name) => workModes.test(name)),
          employmentType: names.find((name) => jobTypes.test(name)),
          applicantLine: topLines.find((line) => /\bapplicants?\b/i.test(line) && /\d/.test(line)),
          limitMessage,
        };
      }),
      {
        easyApply: LINKEDIN_JOBS.page.easyApply,
        companyWebsite: LINKEDIN_JOBS.page.companyWebsite,
        textBox: LINKEDIN_JOBS.page.textBox,
        heading: LINKEDIN_JOBS.page.heading,
        applyControl: { source: LINKEDIN_JOB_TEXT.applyControl.source, flags: LINKEDIN_JOB_TEXT.applyControl.flags },
        workModes: { source: LINKEDIN_JOB_TEXT.workModes.source, flags: LINKEDIN_JOB_TEXT.workModes.flags },
        jobTypes: { source: LINKEDIN_JOB_TEXT.jobTypes.source, flags: LINKEDIN_JOB_TEXT.jobTypes.flags },
        limit: { source: LINKEDIN_JOB_TEXT.limit.source, flags: LINKEDIN_JOB_TEXT.limit.flags },
        maxDescription: MAX_DESCRIPTION_CHARS,
        maxLines: MAX_TOP_LINES,
        maxLimit: MAX_LIMIT_CHARS,
      },
    )
    .catch(() => empty);
  const html = read.descriptionHtml;
  return html === undefined || html.trim() === '' ? { ...read, descriptionHtml: undefined } : read;
}

/**
 * The state a job page is in, from what was read of it. A line near the top that says the account applied wins over everything
 * (a job applied to may still show a button of some kind); then the closed wording; then Easy Apply; then any other Apply control;
 * else there is no apply button. The applied and closed wordings are expected, not seen (see LINKEDIN_JOB_TEXT).
 */
export function jobStateFrom(read: Pick<JobPageRead, 'easyApplyVisible' | 'externalApplyVisible' | 'topLines'>): LinkedInJobState {
  if (read.topLines.some((line) => LINKEDIN_JOB_TEXT.applied.test(line))) return 'already_applied';
  if (read.topLines.some((line) => LINKEDIN_JOB_TEXT.closed.test(line))) return 'closed';
  if (read.easyApplyVisible) return 'can_apply';
  if (read.externalApplyVisible) return 'external_apply';
  return 'no_apply_button';
}

/**
 * The applicant count when a part of the line states it plainly (`57 applicants`, among parts joined by a dot); undefined for
 * "Over 100 applicants" (a floor, not a count) and anything else.
 */
export function applicantCount(line: string | undefined): number | undefined {
  for (const part of (line ?? '').split('·')) {
    const match = /^(\d[\d,]*)\s+(?:applicants?|people clicked apply)$/i.exec(part.trim());
    if (match !== null) return Number(match[1].replace(/,/g, ''));
  }
  return undefined;
}

/** The job with what its page said about it: the work mode and the job type, and the applicant count when it parses cleanly. */
export function enrichJob(job: JobRef, read: Pick<JobPageRead, 'workMode' | 'employmentType' | 'applicantLine'>): JobRef {
  const count = applicantCount(read.applicantLine);
  return {
    ...job,
    ...(job.workMode === undefined && read.workMode !== undefined ? { workMode: read.workMode } : {}),
    ...(read.employmentType === undefined ? {} : { employmentType: read.employmentType }),
    ...(count === undefined ? {} : { applyCount: count }),
  };
}

/**
 * Waits up to `timeoutMs` for any of the job page's markers: Easy Apply, the company-website control, or an applied mark. The
 * applied mark is a line of text, so the wait also ends when the page's first lines say so.
 */
export async function waitForJobMarkers(page: Page, timeoutMs: number): Promise<void> {
  await page
    .locator(`${LINKEDIN_JOBS.page.easyApply}, ${LINKEDIN_JOBS.page.companyWebsite}`)
    .or(page.getByText(LINKEDIN_JOB_TEXT.applied))
    .or(page.getByText(LINKEDIN_JOB_TEXT.closed))
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: timeoutMs })
    .catch(() => undefined);
}
