import type { Page } from 'playwright';
import type { Logger } from '../../core/logger';
import type { JobRef, SearchFilters } from '../../core/types';
import { isLoginRedirect, SessionLostError } from './page-state';
import { NAUKRI_URLS, SELECTORS } from './selectors';

export interface SearchOptions {
  captureTimeoutMs?: number;
  log?: Logger;
}

export const CTC_BUCKETS = ['0to3', '3to6', '6to10', '10to15', '15to25', '25to50', '50to75', '75to100', '100to500'] as const;

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function ctcBucketsAtOrAbove(minLpa: number): string[] {
  return CTC_BUCKETS.filter((bucket) => Number(bucket.split('to')[1]) > minLpa);
}

export function buildSearchUrl(keyword: string, filters: SearchFilters, pageNo: number): string {
  const keywordSlug = slugify(keyword);
  const locationSlug = filters.locations.map(slugify).filter(Boolean).join('-');
  let path = locationSlug ? `/${keywordSlug}-jobs-in-${locationSlug}` : `/${keywordSlug}-jobs`;
  if (pageNo > 1) path += `-${pageNo}`;

  const params = new URLSearchParams();
  params.set('k', keyword);
  if (filters.locations.length) params.set('l', filters.locations.join(', '));
  if (filters.experienceYears !== undefined) params.set('experience', String(filters.experienceYears));
  if (filters.jobAgeDays !== undefined) params.set('jobAge', String(filters.jobAgeDays));
  if (filters.salaryMinLpa !== undefined) {
    for (const bucket of ctcBucketsAtOrAbove(filters.salaryMinLpa)) params.append('ctcFilter', bucket);
  }
  return `https://www.naukri.com${path}?${params.toString()}`;
}

interface SearchApiJob {
  jobId?: string | number;
  title?: string;
  companyName?: string;
  jdURL?: string;
  placeholders?: Array<{ type?: string; label?: string }>;
  createdDate?: number;
}

export function parseSearchApiResponse(body: unknown): JobRef[] {
  const details = (body as { jobDetails?: unknown } | null)?.jobDetails;
  if (!Array.isArray(details)) return [];
  const jobs: JobRef[] = [];
  for (const raw of details as SearchApiJob[]) {
    const id = raw?.jobId === undefined || raw.jobId === null ? undefined : String(raw.jobId);
    if (!id || !raw.title || !raw.jdURL) continue;
    const placeholder = (type: string) => raw.placeholders?.find((p) => p.type === type)?.label;
    jobs.push({
      portal: 'naukri',
      id,
      title: raw.title,
      company: raw.companyName ?? 'Unknown',
      url: raw.jdURL.startsWith('http') ? raw.jdURL : `https://www.naukri.com${raw.jdURL.startsWith('/') ? '' : '/'}${raw.jdURL}`,
      location: placeholder('location'),
      experience: placeholder('experience'),
      salary: placeholder('salary'),
      postedAt: typeof raw.createdDate === 'number' ? new Date(raw.createdDate).toISOString() : undefined,
    });
  }
  return jobs;
}

export async function parseJobCards(page: Page): Promise<JobRef[]> {
  return page.evaluate((sel) => {
    const out: Array<{
      portal: 'naukri';
      id: string;
      title: string;
      company: string;
      url: string;
      location?: string;
      experience?: string;
      salary?: string;
    }> = [];
    for (const card of Array.from(document.querySelectorAll(sel.jobCard))) {
      const link = card.querySelector<HTMLAnchorElement>(sel.jobCardTitle);
      const href = link?.getAttribute('href') ?? '';
      const id = card.getAttribute('data-job-id') ?? href.match(/-(\d+)(?:\?|$)/)?.[1];
      if (!link || !id) continue;
      out.push({
        portal: 'naukri',
        id,
        title: link.textContent?.trim() ?? '',
        company: card.querySelector(sel.jobCardCompany)?.textContent?.trim() || 'Unknown',
        url: href.startsWith('http') ? href : `https://www.naukri.com${href}`,
        location: card.querySelector(sel.jobCardLocation)?.textContent?.trim() || undefined,
        experience: card.querySelector(sel.jobCardExperience)?.textContent?.trim() || undefined,
        salary: card.querySelector(sel.jobCardSalary)?.textContent?.trim() || undefined,
      });
    }
    return out;
  }, SELECTORS);
}

export async function loadSearchPage(page: Page, url: string, options: SearchOptions = {}): Promise<JobRef[]> {
  const capture = page
    .waitForResponse((r) => r.url().includes(NAUKRI_URLS.searchApiPath) && r.status() === 200, {
      timeout: options.captureTimeoutMs ?? 15000,
    })
    .then(async (response) => parseSearchApiResponse(await response.json()))
    .catch(() => undefined);

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  if (isLoginRedirect(page.url())) throw new SessionLostError();
  const fromApi = await capture;
  if (fromApi) {
    options.log?.debug(`naukri: search api returned ${fromApi.length} jobs`);
    return fromApi;
  }

  options.log?.debug('naukri: search api capture missed, reading result cards from the DOM');
  await page
    .locator(SELECTORS.jobCard)
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => {});
  return parseJobCards(page);
}

export async function* searchJobs(page: Page, filters: SearchFilters, options: SearchOptions = {}): AsyncGenerator<JobRef> {
  const seen = new Set<string>();
  for (const keyword of filters.keywords) {
    for (let pageNo = 1; pageNo <= filters.maxPages; pageNo += 1) {
      const url = buildSearchUrl(keyword, filters, pageNo);
      options.log?.info(`naukri: searching "${keyword}" page ${pageNo}`);
      const jobs = await loadSearchPage(page, url, options);
      if (jobs.length === 0) {
        options.log?.info(`naukri: no results for "${keyword}" on page ${pageNo}`);
        break;
      }
      for (const job of jobs) {
        if (seen.has(job.id)) continue;
        seen.add(job.id);
        yield job;
      }
    }
  }
}
