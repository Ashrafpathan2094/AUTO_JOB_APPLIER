import type { Page, Response } from 'playwright';
import { findByKey, httpsUrlOf, idOf, isRecord, numberOf, textOf } from '../../core/json-fields';
import type { JobRef } from '../../core/types';
import { isNaukriJobUrl } from './page-state';
import { NAUKRI_URLS } from './selectors';

/** How long the job page gets, from the start of its load, to show its details reply. */
const REPLY_WAIT_MS = 10000;
/** How long reading the reply's body may take once the reply is in. A body from a page that has gone is never delivered. */
const REPLY_READ_MS = 3000;
/** The most characters the description excerpt holds. */
export const EXCERPT_MAX_CHARS = 600;
/** Only this much of a description is looked at: the excerpt is its start, and markup can run long. */
const DESCRIPTION_LOOKED_AT_CHARS = 20000;
const MAX_SKILLS_PER_LIST = 40;
const MAX_SKILL_CHARS = 80;

/** True for the address of a job page's details reply: on naukri.com, with the details path in it. */
export function isJobApiUrl(url: string): boolean {
  return url.includes(NAUKRI_URLS.jobApiPath) && isNaukriJobUrl(url);
}

/**
 * Starts waiting for the details reply the job page loads for itself. Call it before the navigation that triggers the reply.
 * The promise never rejects: it settles with the reply, or with undefined when none arrives in time or the page goes.
 */
export function listenForJobReply(page: Page): Promise<Response | undefined> {
  return page
    .waitForResponse((response) => response.status() === 200 && isJobApiUrl(response.url()), { timeout: REPLY_WAIT_MS })
    .catch(() => undefined);
}

/** The JSON of a captured reply, or undefined when there is none, it cannot be read, or reading it takes too long. */
export async function readJobReply(capture: Promise<Response | undefined>): Promise<unknown> {
  const response = await capture;
  if (!response) return undefined;
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), REPLY_READ_MS);
  });
  const body = response.json().catch(() => undefined) as Promise<unknown>;
  try {
    return await Promise.race([body, limit]);
  } finally {
    clearTimeout(timer);
  }
}

const NAMED_ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
]);

/** Text for an HTML entity: the named ones a description uses, and numeric ones. Anything else is left as written. */
function decodeEntity(match: string, body: string): string {
  if (body.startsWith('#')) {
    const hex = body[1] === 'x' || body[1] === 'X';
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    const usable = Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return usable ? String.fromCodePoint(code) : ' ';
  }
  return NAMED_ENTITIES.get(body.toLowerCase()) ?? match;
}

/**
 * The start of a job description as plain text. Line-breaking tags become spaces and the others vanish, the common HTML
 * entities are decoded, whitespace collapses to single spaces, and the result is cut to EXCERPT_MAX_CHARS. Undefined when
 * the description holds no text.
 */
export function excerptOf(description: unknown): string | undefined {
  const html = textOf(description);
  if (html === undefined) return undefined;
  const text = html
    .slice(0, DESCRIPTION_LOOKED_AT_CHARS)
    .replace(/<\/?(?:br|p|div|li|ul|ol|tr|h[1-6])\b[^<>]*>/gi, ' ')
    .replace(/<[^<>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, decodeEntity)
    .replace(/\s+/g, ' ')
    .trim();
  if (text === '') return undefined;
  const cut = text.slice(0, EXCERPT_MAX_CHARS);
  // A cut through the middle of a surrogate pair would leave half a character.
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** The labels in a list of { label } objects, in order, without repeats, within the size limits. */
function labelsOf(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const labels: string[] = [];
  for (const item of list) {
    const label = textOf(isRecord(item) ? item.label : item)?.slice(0, MAX_SKILL_CHARS);
    if (label !== undefined && !labels.includes(label) && labels.length < MAX_SKILLS_PER_LIST) labels.push(label);
  }
  return labels;
}

function skillsOf(keySkills: unknown): JobRef['skills'] {
  if (!isRecord(keySkills)) return undefined;
  const preferred = labelsOf(keySkills.preferred);
  const other = labelsOf(keySkills.other);
  return preferred.length + other.length > 0 ? { preferred, other } : undefined;
}

/**
 * The full description markup of a details reply about this job, for the links and email addresses it holds (the excerpt
 * keeps only its start). Undefined for a reply about another job, or with no description.
 */
export function descriptionHtmlOf(body: unknown, jobId: string): string | undefined {
  const details = isRecord(body) ? body.jobDetails : undefined;
  if (!isRecord(details)) return undefined;
  const reportedId = idOf(details.jobId);
  if (reportedId !== undefined && reportedId !== jobId) return undefined;
  return typeof details.description === 'string' && details.description.trim() !== '' ? details.description : undefined;
}

/**
 * The job with what its page's details reply says about it: skills, salary, counts, role, and a text excerpt of the
 * description. A field the reply does not hold keeps the job's own value, and a body that is not a details reply for this
 * job (malformed, or about another job) leaves the job as it is. The input is never changed.
 */
export function enrichJobFromApi(job: JobRef, body: unknown): JobRef {
  const details = isRecord(body) ? body.jobDetails : undefined;
  if (!isRecord(details)) return job;
  // A reply about another job must not put its skills and salary on this one.
  const reportedId = idOf(details.jobId);
  if (reportedId !== undefined && reportedId !== job.id) return job;

  // A job taken from a recruiter invite comes without its company (the invite names only the recruiter or the consultancy,
  // which are never kept), so the page's own company name fills that placeholder; a known company is never replaced.
  const placeholderCompany = job.company.trim() === '' || job.company === 'Unknown';
  const found: Partial<JobRef> = {
    company: placeholderCompany ? textOf(isRecord(details.companyDetail) ? details.companyDetail.name : undefined) : undefined,
    title: job.title.trim() === '' ? textOf(details.title) : undefined,
    skills: skillsOf(details.keySkills),
    salaryText: textOf(isRecord(details.salaryDetail) ? details.salaryDetail.label : undefined),
    experienceText: textOf(details.experienceText),
    vacancy: numberOf(details.vacancy),
    applyCount: numberOf(details.applyCount),
    viewCount: numberOf(details.viewCount),
    employmentType: textOf(details.employmentType),
    workMode: textOf(details.wfhLabel),
    role: textOf(details.jobRole),
    industry: textOf(details.industry),
    functionalArea: textOf(details.functionalArea),
    descriptionExcerpt: excerptOf(details.description),
    logoUrl: findByKey(details, /^clientlogo$/i, httpsUrlOf),
  };
  // Only the fields that were read: a spread of undefined would erase what the job already holds.
  const read = Object.entries(found).filter(([, value]) => value !== undefined);
  return read.length === 0 ? job : { ...job, ...(Object.fromEntries(read) as Partial<JobRef>) };
}
