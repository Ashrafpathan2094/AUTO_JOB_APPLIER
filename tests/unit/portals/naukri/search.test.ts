import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { createLogger, type Logger } from '../../../../src/core/logger';
import type { SearchFilters } from '../../../../src/core/types';
import {
  buildSearchUrl,
  ctcBucketsAtOrAbove,
  isSearchApiUrl,
  loadSearchPage,
  parseJobCards,
  parseSearchApiResponse,
  readLoginFlag,
  readSearchReply,
  searchJobs,
  slugify,
} from '../../../../src/portals/naukri/search';
import { AccessDeniedError, SessionLostError } from '../../../../src/portals/naukri/page-state';
import { NAUKRI_URLS } from '../../../../src/portals/naukri/selectors';
import { accessDeniedDocument } from '../../../helpers/access-denied';
import { fixturePath, hasFixture, keepOffline, loadFixture, useBrowser } from '../../../helpers/browser';
import { useLoginServer } from '../../../helpers/login-server';

const getPage = useBrowser();
const getLoginUrl = useLoginServer();
const filters: SearchFilters = { keywords: ['react developer'], locations: ['Bengaluru', 'Remote'], maxPages: 2 };

describe('slugify', () => {
  it('lowercases and dashes', () => {
    expect(slugify('React  Developer / Node.js')).toBe('react-developer-node-js');
  });
});

describe('ctcBucketsAtOrAbove', () => {
  it('keeps buckets whose upper bound exceeds the minimum', () => {
    expect(ctcBucketsAtOrAbove(6)).toEqual(['6to10', '10to15', '15to25', '25to50', '50to75', '75to100', '100to500']);
    expect(ctcBucketsAtOrAbove(5)).toContain('3to6');
  });
});

describe('buildSearchUrl', () => {
  it('builds the slug path and query parameters', () => {
    const url = new URL(buildSearchUrl('react developer', { ...filters, experienceYears: 2, jobAgeDays: 7, salaryMinLpa: 6 }, 1));
    expect(url.origin).toBe('https://www.naukri.com');
    expect(url.pathname).toBe('/react-developer-jobs-in-bengaluru-remote');
    expect(url.searchParams.get('k')).toBe('react developer');
    expect(url.searchParams.get('l')).toBe('Bengaluru, Remote');
    expect(url.searchParams.get('experience')).toBe('2');
    expect(url.searchParams.get('jobAge')).toBe('7');
    expect(url.searchParams.getAll('ctcFilter')).toEqual(ctcBucketsAtOrAbove(6));
  });

  it('omits location and optional filters when absent and appends the page number', () => {
    const url = new URL(buildSearchUrl('node', { keywords: ['node'], locations: [], maxPages: 3 }, 2));
    expect(url.pathname).toBe('/node-jobs-2');
    expect(url.searchParams.has('l')).toBe(false);
    expect(url.searchParams.has('experience')).toBe(false);
    expect(url.searchParams.has('ctcFilter')).toBe(false);
  });
});

describe('parseSearchApiResponse', () => {
  it('maps the known shape and skips entries without an id', () => {
    const jobs = parseSearchApiResponse({
      jobDetails: [
        {
          jobId: 123,
          title: 'React Dev',
          companyName: 'Co',
          jdURL: '/job-listings-react-dev-co-123',
          placeholders: [
            { type: 'experience', label: '2-4 Yrs' },
            { type: 'salary', label: 'Not disclosed' },
            { type: 'location', label: 'Bengaluru' },
          ],
          createdDate: 1760000000000,
        },
        { title: 'No id', jdURL: '/x' },
      ],
    });
    expect(jobs).toEqual([
      {
        portal: 'naukri',
        id: '123',
        title: 'React Dev',
        company: 'Co',
        url: 'https://www.naukri.com/job-listings-react-dev-co-123',
        location: 'Bengaluru',
        experience: '2-4 Yrs',
        salary: 'Not disclosed',
        postedAt: new Date(1760000000000).toISOString(),
      },
    ]);
  });

  it('returns an empty list for junk', () => {
    expect(parseSearchApiResponse(null)).toEqual([]);
    expect(parseSearchApiResponse({ jobDetails: 'nope' })).toEqual([]);
  });

  it('resolves slashless, protocol-relative and absolute job urls against the naukri home page', () => {
    const jobs = parseSearchApiResponse({
      jobDetails: [
        { jobId: 1, title: 'Slashless', jdURL: 'job-listings-slashless-1' },
        { jobId: 2, title: 'Protocol relative', jdURL: '//www.naukri.com/job-listings-proto-2' },
        { jobId: 3, title: 'Absolute', jdURL: 'https://www.naukri.com/job-listings-absolute-3' },
      ],
    });
    expect(jobs.map((j) => j.url)).toEqual([
      'https://www.naukri.com/job-listings-slashless-1',
      'https://www.naukri.com/job-listings-proto-2',
      'https://www.naukri.com/job-listings-absolute-3',
    ]);
  });

  it('keeps a job with an out-of-range createdDate and leaves postedAt unset', () => {
    const jobs = parseSearchApiResponse({
      jobDetails: [{ jobId: 9, title: 'Odd date', jdURL: '/job-listings-odd-date-9', createdDate: 1e20 }],
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.id).toBe('9');
    expect(jobs[0]?.postedAt).toBeUndefined();
  });

  it('skips a job whose url cannot be parsed and keeps the rest', () => {
    const jobs = parseSearchApiResponse({
      jobDetails: [
        { jobId: 4, title: 'Broken url', jdURL: 'http://[bad' },
        { jobId: 5, title: 'Fine', jdURL: '/job-listings-fine-5' },
      ],
    });
    expect(jobs.map((j) => j.id)).toEqual(['5']);
  });

  it.skipIf(!hasFixture('search-api-1.json'))('parses the captured response', () => {
    const jobs = parseSearchApiResponse(JSON.parse(readFileSync(fixturePath('search-api-1.json'), 'utf8')));
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      expect(job.id).toMatch(/\S/);
      expect(job.title).toMatch(/\S/);
      expect(job.url).toMatch(/^https:\/\/www\.naukri\.com\//);
    }
    expect(new Set(jobs.map((j) => j.id)).size).toBe(jobs.length);
  });
});

describe('parseJobCards', () => {
  it.skipIf(!hasFixture('search-results.html'))('reads cards from the captured results page', async () => {
    await loadFixture(getPage(), 'search-results.html');
    const jobs = await parseJobCards(getPage());
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      expect(job.id).toMatch(/^\d+$/);
      expect(job.title).toMatch(/\S/);
      expect(job.url).toMatch(/^https?:\/\//);
    }
  });

  it('returns an empty list when there are no cards', async () => {
    await getPage().setContent('<html><body><p>No jobs</p></body></html>');
    expect(await parseJobCards(getPage())).toEqual([]);
  });

  it('falls back to the href id when data-job-id is empty', async () => {
    await getPage().setContent(
      '<html><body><div class="srp-jobtuple-wrapper" data-job-id=""><a class="title" href="/job-listings-empty-attr-555?src=x">Empty attr</a></div></body></html>',
    );
    const jobs = await parseJobCards(getPage());
    expect(jobs.map((j) => [j.id, j.url])).toEqual([['555', 'https://www.naukri.com/job-listings-empty-attr-555?src=x']]);
  });

  it('skips cards whose link has no href or an unparseable href', async () => {
    await getPage().setContent(`<html><body>
      <div class="srp-jobtuple-wrapper" data-job-id="1"><a class="title">No link</a></div>
      <div class="srp-jobtuple-wrapper" data-job-id="2"><a class="title" href="http://[bad">Broken</a></div>
      <div class="srp-jobtuple-wrapper" data-job-id="3"><a class="title" href="/job-listings-ok-3">Fine</a></div>
    </body></html>`);
    expect((await parseJobCards(getPage())).map((j) => j.id)).toEqual(['3']);
  });
});

const nodeFilters: SearchFilters = { keywords: ['node'], locations: [], maxPages: 5 };
const routedOptions = { captureTimeoutMs: 3000, domWaitMs: 300 };

/** The path buildSearchUrl gives for a page, so each route matches the request the code makes. */
function searchPath(pageNo: number): string {
  return new URL(buildSearchUrl('node', nodeFilters, pageNo)).pathname;
}

function apiBody(ids: number[]): { jobDetails: unknown[] } {
  return {
    jobDetails: ids.map((id) => ({ jobId: id, title: `Job ${id}`, companyName: 'Acme', jdURL: `/job-listings-job-${id}` })),
  };
}

function resultCard(id: number): string {
  return `<div class="srp-jobtuple-wrapper" data-job-id="${id}"><a class="title" href="/job-listings-card-${id}">Card ${id}</a><a class="comp-name">Acme</a></div>`;
}

/** A results document. When apiPage is set, an inline script calls the search API for that page. */
function resultsDocument(apiPage: number | undefined, cards: string[] = []): string {
  const call = apiPage === undefined ? '' : `<script>fetch('https://www.naukri.com${NAUKRI_URLS.searchApiPath}?page=${apiPage}')</script>`;
  return `<!doctype html><html><body>${call}${cards.join('')}</body></html>`;
}

// This markup must follow the captcha selector in selectors.ts. Update it when the spike changes it.
const CAPTCHA_DOCUMENT = '<!doctype html><html><body><div id="captcha-box">verify you are human</div></body></html>';

/** Three result pages: page 1 has jobs 1 and 2, page 2 has jobs 2 and 3, page 3 is empty. */
function threePages(): { documents: Record<string, string>; apiBodies: Record<string, unknown> } {
  return {
    documents: {
      [searchPath(1)]: resultsDocument(1),
      [searchPath(2)]: resultsDocument(2),
      [searchPath(3)]: resultsDocument(3),
    },
    apiBodies: { 1: apiBody([1, 2]), 2: apiBody([2, 3]), 3: apiBody([]) },
  };
}

/**
 * Fulfils every naukri.com request so nothing reaches the network. A document is served from `documents` by path,
 * a search API call gets the body for its `page` query value, and anything else gets a 404. A path in `loggedOut`
 * redirects to the local login page instead, and a path in `challenged` shows a captcha instead; a test lifts either by
 * removing the path from its set. Returns a function that reports how many documents the code has requested from naukri.com.
 */
async function serveNaukri(
  page: Page,
  documents: Record<string, string>,
  apiBodies: Record<string, unknown> = {},
  loggedOut: ReadonlySet<string> = new Set(),
  challenged: ReadonlySet<string> = new Set(),
): Promise<() => number> {
  let documentRequests = 0;
  await page.route('https://www.naukri.com/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.resourceType() === 'document') {
      documentRequests += 1;
      if (loggedOut.has(url.pathname)) return route.fulfill({ status: 302, headers: { location: getLoginUrl() } });
      if (challenged.has(url.pathname)) return route.fulfill({ status: 200, contentType: 'text/html', body: CAPTCHA_DOCUMENT });
      const html = documents[url.pathname];
      if (html !== undefined) return route.fulfill({ status: 200, contentType: 'text/html', body: html });
    } else if (request.url().includes(NAUKRI_URLS.searchApiPath)) {
      const body = apiBodies[url.searchParams.get('page') ?? ''];
      if (body !== undefined) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
  });
  return () => documentRequests;
}

describe('loadSearchPage', () => {
  it('throws SessionLostError when the search redirects to the login page', async () => {
    const page = getPage();
    const searchUrl = buildSearchUrl('react', { keywords: ['react'], locations: [], maxPages: 1 }, 1);
    // The redirect goes to the local login page: a redirect target is not routed, so naukri.com would be reached for real.
    await page.route('https://www.naukri.com/**', (route) => {
      if (route.request().url() === searchUrl) return route.fulfill({ status: 302, headers: { location: getLoginUrl() } });
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    });
    await expect(loadSearchPage(page, searchUrl, { captureTimeoutMs: 200 })).rejects.toBeInstanceOf(SessionLostError);
    expect(page.url()).toBe(getLoginUrl());
  });

  it('throws a captcha SessionLostError when the results page shows a captcha, and leaves that page open', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: apiBody([1]) }, new Set(), new Set([searchPath(1)]));
    const error = await loadSearchPage(page, buildSearchUrl('node', nodeFilters, 1), routedOptions).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(SessionLostError);
    expect(error).toMatchObject({ kind: 'captcha' });
    expect(new URL(page.url()).pathname).toBe(searchPath(1));
  });

  it('does not mistake the invisible reCAPTCHA badge on a results page for a challenge', async () => {
    const page = getPage();
    const badge =
      '<div class="grecaptcha-badge" style="width:256px;height:60px"><div class="grecaptcha-logo" style="width:256px;height:60px"></div></div>';
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1, [badge]) }, { 1: apiBody([1]) });
    const jobs = await loadSearchPage(page, buildSearchUrl('node', nodeFilters, 1), routedOptions);
    expect(jobs.map((j) => j.id)).toEqual(['1']);
  });

  it('returns the jobs from the captured search API response', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: apiBody([1, 2]) });
    const jobs = await loadSearchPage(page, buildSearchUrl('node', nodeFilters, 1), routedOptions);
    expect(jobs.map((j) => [j.id, j.url])).toEqual([
      ['1', 'https://www.naukri.com/job-listings-job-1'],
      ['2', 'https://www.naukri.com/job-listings-job-2'],
    ]);
  });

  it('reads the result cards when no search API call is made', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(undefined, [resultCard(7), resultCard(8)]) });
    const jobs = await loadSearchPage(page, buildSearchUrl('node', nodeFilters, 1), { captureTimeoutMs: 300, domWaitMs: 300 });
    expect(jobs.map((j) => [j.id, j.title, j.company])).toEqual([
      ['7', 'Card 7', 'Acme'],
      ['8', 'Card 8', 'Acme'],
    ]);
  });

  it('reads the result cards when the search API returns no jobs', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1, [resultCard(7)]) }, { 1: { jobDetails: [] } });
    const jobs = await loadSearchPage(page, buildSearchUrl('node', nodeFilters, 1), routedOptions);
    expect(jobs.map((j) => j.id)).toEqual(['7']);
  });
});

describe('searchJobs', () => {
  it('yields each job once across pages and stops at the first empty page', async () => {
    const page = getPage();
    const { documents, apiBodies } = threePages();
    const documentRequests = await serveNaukri(page, documents, apiBodies);
    const ids: string[] = [];
    for await (const job of searchJobs(page, nodeFilters, routedOptions)) ids.push(job.id);
    expect(ids).toEqual(['1', '2', '3']);
    expect(documentRequests()).toBe(3);
  });

  it('opens no further pages once the consumer stops', async () => {
    const page = getPage();
    const { documents, apiBodies } = threePages();
    const documentRequests = await serveNaukri(page, documents, apiBodies);
    const ids: string[] = [];
    for await (const job of searchJobs(page, nodeFilters, routedOptions)) {
      ids.push(job.id);
      break;
    }
    expect(ids).toEqual(['1']);
    expect(documentRequests()).toBe(1);
  });
});

/** A logger that keeps the warnings it is given. */
function captureWarnings(): { log: Logger; warnings: string[] } {
  const warnings: string[] = [];
  const warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
  return { log: createLogger('debug', { debug() {}, info() {}, warn, error() {} }), warnings };
}

describe('searchJobs when a results page fails to load', () => {
  it('warns with the first line of the error and goes on with the next keyword', async () => {
    const page = getPage();
    const { log, warnings } = captureWarnings();
    const filters: SearchFilters = { keywords: ['broken', 'node'], locations: [], maxPages: 2 };
    const brokenPath = new URL(buildSearchUrl('broken', filters, 1)).pathname;
    const { documents, apiBodies } = threePages();
    await serveNaukri(page, documents, apiBodies);
    // Registered last, so it runs before the general naukri.com handler.
    await page.route((url) => url.pathname === brokenPath, (route) => route.abort('failed'));
    const ids: string[] = [];
    for await (const job of searchJobs(page, filters, { ...routedOptions, log })) ids.push(job.id);
    expect(ids).toEqual(['1', '2', '3']);
    const failures = warnings.filter((line) => line.includes('could not load'));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('"broken" page 1');
    expect(failures[0]).toContain('net::ERR_FAILED');
    expect(failures[0]).not.toContain('Call log');
    expect(failures[0]).not.toContain('\n');
  });

  it('ends the search with the error when the page itself has been closed', async () => {
    const page = getPage();
    await page.close();
    const search = async () => {
      for await (const _job of searchJobs(page, nodeFilters, routedOptions)) break;
    };
    await expect(search()).rejects.toThrow(/closed/);
  });
});

describe('searchJobs session recovery', () => {
  const onePage: SearchFilters = { ...nodeFilters, maxPages: 1 };

  async function idsFrom(page: Page, filters: SearchFilters, options: Parameters<typeof searchJobs>[2]): Promise<string[]> {
    const ids: string[] = [];
    for await (const job of searchJobs(page, filters, options)) ids.push(job.id);
    return ids;
  }

  it('asks onSessionLost to restore the session, then loads the same page again', async () => {
    const page = getPage();
    const loggedOut = new Set([searchPath(1)]);
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: apiBody([1]) }, loggedOut);
    let restored = 0;
    const kinds: string[] = [];
    const onSessionLost = async (error: SessionLostError) => {
      restored += 1;
      kinds.push(error.kind);
      loggedOut.clear();
    };
    expect(await idsFrom(page, onePage, { ...routedOptions, onSessionLost })).toEqual(['1']);
    expect(restored).toBe(1);
    expect(kinds).toEqual(['login']);
  });

  it('hands a captcha to onSessionLost, then loads the same page again', async () => {
    const page = getPage();
    const challenged = new Set([searchPath(1)]);
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: apiBody([1]) }, new Set(), challenged);
    const kinds: string[] = [];
    const onSessionLost = async (error: SessionLostError) => {
      kinds.push(error.kind);
      challenged.clear();
    };
    expect(await idsFrom(page, onePage, { ...routedOptions, onSessionLost })).toEqual(['1']);
    expect(kinds).toEqual(['captcha']);
  });

  it('lets a captcha that is still showing after one recovery attempt propagate', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: apiBody([1]) }, new Set(), new Set([searchPath(1)]));
    const kinds: string[] = [];
    const onSessionLost = async (error: SessionLostError) => {
      kinds.push(error.kind);
    };
    await expect(idsFrom(page, onePage, { ...routedOptions, onSessionLost })).rejects.toMatchObject({ kind: 'captcha' });
    expect(kinds).toEqual(['captcha']);
  });

  it('lets a second session loss on the same page propagate after one recovery attempt', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: apiBody([1]) }, new Set([searchPath(1)]));
    let restored = 0;
    const onSessionLost = async () => {
      restored += 1;
    };
    await expect(idsFrom(page, onePage, { ...routedOptions, onSessionLost })).rejects.toBeInstanceOf(SessionLostError);
    expect(restored).toBe(1);
  });

  it('allows one recovery for each page', async () => {
    const page = getPage();
    const { documents, apiBodies } = threePages();
    const loggedOut = new Set([searchPath(1), searchPath(2)]);
    await serveNaukri(page, documents, apiBodies, loggedOut);
    let restored = 0;
    const onSessionLost = async () => {
      restored += 1;
      // The session comes back for one page at a time, so the next page has to ask again.
      const [next] = loggedOut;
      if (next !== undefined) loggedOut.delete(next);
    };
    expect(await idsFrom(page, { ...nodeFilters, maxPages: 3 }, { ...routedOptions, onSessionLost })).toEqual(['1', '2', '3']);
    expect(restored).toBe(2);
  });

  it('lets an error from onSessionLost end the search rather than moving on to the next keyword', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: apiBody([1]) }, new Set([searchPath(1)]));
    const onSessionLost = async () => {
      throw new Error('interrupted');
    };
    const twoKeywords: SearchFilters = { ...onePage, keywords: ['node', 'react'] };
    await expect(idsFrom(page, twoKeywords, { ...routedOptions, onSessionLost })).rejects.toThrow('interrupted');
  });

  it('propagates a session loss at once when there is no onSessionLost', async () => {
    const page = getPage();
    const documentRequests = await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: apiBody([1]) }, new Set([searchPath(1)]));
    await expect(idsFrom(page, onePage, routedOptions)).rejects.toBeInstanceOf(SessionLostError);
    // One request to naukri.com: the login page it redirected to is served locally, and the search page is not tried again.
    expect(documentRequests()).toBe(1);
  });
});

describe('searches when Naukri refuses the browser', () => {
  const twoKeywords: SearchFilters = { keywords: ['node', 'react'], locations: [], maxPages: 2 };
  const reactPath = new URL(buildSearchUrl('react', twoKeywords, 1)).pathname;

  /** Collects the ids into `ids` as they come, so a test can see what was yielded before an error ended the search. */
  async function collect(page: Page, filters: SearchFilters, options: Parameters<typeof searchJobs>[2], ids: string[]): Promise<void> {
    for await (const job of searchJobs(page, filters, options)) ids.push(job.id);
  }

  it('makes loadSearchPage throw AccessDeniedError, with the denied page left in front', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: accessDeniedDocument() }, { 1: apiBody([1]) });
    const error = await loadSearchPage(page, buildSearchUrl('node', nodeFilters, 1), routedOptions).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(AccessDeniedError);
    expect(new URL(page.url()).pathname).toBe(searchPath(1));
  });

  it('ends the search with the error rather than moving on to the next keyword or asking for a login', async () => {
    const page = getPage();
    const documentRequests = await serveNaukri(
      page,
      { [searchPath(1)]: accessDeniedDocument(), [reactPath]: resultsDocument(1) },
      { 1: apiBody([1]) },
    );
    let asked = 0;
    const onSessionLost = async () => {
      asked += 1;
    };
    const ids: string[] = [];
    await expect(collect(page, twoKeywords, { ...routedOptions, onSessionLost }, ids)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(ids).toEqual([]);
    // Only the first keyword's page was opened.
    expect(documentRequests()).toBe(1);
    expect(asked).toBe(0);
  });

  it('yields the jobs found before the wall, then ends with the error', async () => {
    const page = getPage();
    const { documents, apiBodies } = threePages();
    await serveNaukri(page, { ...documents, [searchPath(2)]: accessDeniedDocument() }, apiBodies);
    const ids: string[] = [];
    await expect(collect(page, nodeFilters, routedOptions, ids)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(ids).toEqual(['1', '2']);
  });
});

describe('readLoginFlag', () => {
  it.each([
    [{ isLoggedIn: true }, true],
    [{ isLoggedIn: false }, false],
    [{ isLoggedIn: false, noOfJobs: 0, jobDetails: [] }, false],
  ])('reads %j as %s', (body, expected) => {
    expect(readLoginFlag(body)).toBe(expected);
  });

  it.each([[null], [undefined], ['text'], [7], [[]], [{}], [{ jobDetails: [] }], [{ isLoggedIn: 'true' }], [{ isLoggedIn: 1 }], [{ isLoggedIn: null }]])(
    'gives undefined for %j, since it holds no boolean isLoggedIn',
    (body) => {
      expect(readLoginFlag(body)).toBeUndefined();
    },
  );
});

describe('loadSearchPage and the login flag in the search reply', () => {
  const url = () => buildSearchUrl('node', nodeFilters, 1);

  it('throws a login SessionLostError when the reply says the browser is logged out, even with jobs in it', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: { ...apiBody([1, 2]), isLoggedIn: false } });
    const error = await loadSearchPage(page, url(), routedOptions).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(SessionLostError);
    // The page was reached before any Apply click, so nothing can have been submitted.
    expect(error).toMatchObject({ kind: 'login', submitAttempted: false });
  });

  it('does not fall back to the result cards on the page when the reply says logged out', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1, [resultCard(7)]) }, { 1: { ...apiBody([]), isLoggedIn: false } });
    await expect(loadSearchPage(page, url(), routedOptions)).rejects.toMatchObject({ kind: 'login' });
  });

  it('returns the jobs when the reply says the browser is logged in', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: { ...apiBody([1, 2]), isLoggedIn: true } });
    const jobs = await loadSearchPage(page, url(), routedOptions);
    expect(jobs.map((job) => job.id)).toEqual(['1', '2']);
  });

  it('asks onSessionLost for a login when the reply says logged out, then loads the same page again', async () => {
    const page = getPage();
    const apiBodies: Record<string, unknown> = { 1: { ...apiBody([1]), isLoggedIn: false } };
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, apiBodies);
    const kinds: string[] = [];
    const onSessionLost = async (error: SessionLostError) => {
      kinds.push(error.kind);
      // The person logged in, so the reply changes.
      apiBodies[1] = { ...apiBody([1]), isLoggedIn: true };
    };
    const ids: string[] = [];
    for await (const job of searchJobs(page, { ...nodeFilters, maxPages: 1 }, { ...routedOptions, onSessionLost })) ids.push(job.id);
    expect(ids).toEqual(['1']);
    expect(kinds).toEqual(['login']);
  });
});

describe('isSearchApiUrl', () => {
  const api = NAUKRI_URLS.searchApiPath;

  it.each([
    ['the API path with a query', `https://www.naukri.com${api}?noOfResults=20&k=react`],
    ['the bare API path', `https://www.naukri.com${api}`],
    ['a path that goes on after the API path', `https://www.naukri.com${api}/page/2`],
    ['the default https port spelled out', `https://www.naukri.com:443${api}?page=1`],
    ['the host in capital letters', `https://WWW.NAUKRI.COM${api}`],
  ])('accepts %s', (_label, url) => {
    expect(isSearchApiUrl(url)).toBe(true);
  });

  it.each([
    ['the same path on another origin', `https://other.example${api}?page=1`],
    ['the same path on a subdomain of naukri.com', `https://api.naukri.com${api}`],
    ['the same path on a host that only begins like Naukri\'s', `https://www.naukri.com.example${api}`],
    ['the same path over plain http', `http://www.naukri.com${api}`],
    ['the same path on another port', `https://www.naukri.com:8443${api}`],
    ['user details that name Naukri in front of another host', `https://www.naukri.com@other.example${api}`],
    ['the API path only in the query', `https://www.naukri.com/redirect?to=${api}`],
    ['the API path only in the fragment', `https://www.naukri.com/results#${api}`],
    ['the API path after another path', `https://www.naukri.com/x${api}`],
    ['text that is not an address', 'not an address'],
    ['an empty string', ''],
  ])('rejects %s', (_label, url) => {
    expect(isSearchApiUrl(url)).toBe(false);
  });
});

describe('readSearchReply', () => {
  it('gives the JSON of the next 200 reply from the search API', async () => {
    const page = getPage();
    const body = { ...apiBody([4]), isLoggedIn: true };
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, { 1: body });
    const reply = readSearchReply(page, 3000);
    await page.goto(buildSearchUrl('node', nodeFilters, 1), { waitUntil: 'domcontentloaded' });
    expect(await reply).toEqual(body);
  });

  it('ignores a reply with the same path from another origin, and reads the one from Naukri that follows it', async () => {
    const page = getPage();
    await keepOffline(page);
    const own = { ...apiBody([4]), isLoggedIn: true };
    // The page asks another origin for the same path first, and Naukri second.
    const call = `<script>fetch('https://other.example${NAUKRI_URLS.searchApiPath}?page=1').catch(() => {}).then(() => fetch('${NAUKRI_URLS.searchApiPath}?page=1'))</script>`;
    await serveNaukri(page, { [searchPath(1)]: `<!doctype html><html><body>${call}</body></html>` }, { 1: own });
    await page.route('https://other.example/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ isLoggedIn: false, decoy: true }),
      }),
    );
    const reply = readSearchReply(page, 3000);
    await page.goto(buildSearchUrl('node', nodeFilters, 1), { waitUntil: 'domcontentloaded' });
    expect(await reply).toEqual(own);
  });

  it('gives undefined when the search API answers with anything but a 200 before the timeout', async () => {
    const page = getPage();
    await serveNaukri(page, { [searchPath(1)]: resultsDocument(1) }, {});
    const reply = readSearchReply(page, 300);
    await page.goto(buildSearchUrl('node', nodeFilters, 1), { waitUntil: 'domcontentloaded' });
    expect(await reply).toBeUndefined();
  });

  it('gives undefined, within the timeout, when the body of the reply never finishes arriving', async () => {
    // The body of a reply from a page that has gone is never delivered. A real browser cannot be made to do that on cue, so
    // the page is a stand-in whose reply never finishes.
    const neverFinishes = { json: () => new Promise<never>(() => {}) };
    const standIn = { waitForResponse: async () => neverFinishes } as unknown as Page;
    const started = Date.now();
    expect(await readSearchReply(standIn, 200)).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
