import type { Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { entriesOf, readApollo, refId, type ApolloData } from './apollo';
import { BEHAVIOUR, WELLFOUND_URLS } from './selectors';

/** How long the applications page gets to fetch its list, and how often it is looked at meanwhile. */
const LIST_WAIT_MS = 10000;
const LIST_POLL_MS = 500;

/** The ids of the jobs the applications page lists: each `JobApplication`'s `jobListing` (seen 2026-11-07). */
export function appliedIdsFrom(data: ApolloData): Set<string> {
  const ids = new Set<string>();
  for (const application of entriesOf(data, 'JobApplication')) {
    const id = refId(application.jobListing);
    if (id !== undefined) ids.add(id);
  }
  return ids;
}

/**
 * The jobs the account has applied to, read once from Wellfound's applications page: a job's own page does not say (facts
 * section 3). A page that cannot be read gives an empty set and a warning; the tool's own records still keep it from applying
 * twice to a job it applied to.
 */
export async function readAppliedIds(page: Page, options: { log?: Logger; waitMs?: number } = {}): Promise<Set<string>> {
  try {
    await page.goto(WELLFOUND_URLS.applications, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(BEHAVIOUR.settleMs);
    // The list is fetched after the page loads (seen 2026-11-07), so it gets a while to land in the page's data.
    const deadline = Date.now() + (options.waitMs ?? LIST_WAIT_MS);
    let ids = appliedIdsFrom(await readApollo(page));
    while (ids.size === 0 && Date.now() < deadline) {
      await page.waitForTimeout(LIST_POLL_MS);
      ids = appliedIdsFrom(await readApollo(page));
    }
    options.log?.info(`wellfound: the applications page lists ${ids.size} jobs applied to`);
    return ids;
  } catch (error) {
    if (page.isClosed()) throw error;
    options.log?.warn(`wellfound: could not read the applications page (${describeFailure(error)}); only the tool's own records keep it from applying twice`);
    return new Set();
  }
}
