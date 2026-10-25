import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SearchFilters } from '../../../../src/core/types';
import {
  buildSearchUrl,
  ctcBucketsAtOrAbove,
  loadSearchPage,
  parseJobCards,
  parseSearchApiResponse,
  slugify,
} from '../../../../src/portals/naukri/search';
import { SessionLostError } from '../../../../src/portals/naukri/page-state';
import { NAUKRI_URLS } from '../../../../src/portals/naukri/selectors';
import { fixturePath, hasFixture, loadFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();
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
});

describe('loadSearchPage', () => {
  it('throws SessionLostError when the search redirects to the login page', async () => {
    const page = getPage();
    const searchUrl = buildSearchUrl('react', { keywords: ['react'], locations: [], maxPages: 1 }, 1);
    await page.route('https://www.naukri.com/**', (route) => {
      const url = route.request().url();
      if (url === searchUrl) return route.fulfill({ status: 302, headers: { location: NAUKRI_URLS.login } });
      if (url === NAUKRI_URLS.login) {
        return route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body><p>Log in</p></body></html>' });
      }
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    });
    await expect(loadSearchPage(page, searchUrl, { captureTimeoutMs: 200 })).rejects.toBeInstanceOf(SessionLostError);
  });
});
