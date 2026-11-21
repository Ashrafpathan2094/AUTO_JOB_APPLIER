// Reads the tracked applications (the ones the pipeline and the companies page are made of) in full: the API answers 200 at a time,
// so this pages through until it has them all.

import { api } from './api.js';

export const TRACKED_KINDS = ['application', 'unknown', 'site_only'];

const PAGE_SIZE = 200;
const MAX_PAGES = 25;

/**
 * Every tracked application that matches `params` (a date range, say), newest first. Resolves `{ rows, total, aiMinScore }`,
 * the last being AI_MATCH_MIN_SCORE as the list carries it (null when it does not), which each AI score is toned against.
 */
export async function loadTrackedApplications({ params = {}, signal } = {}) {
  const rows = new Map();
  let total = 0;
  let aiMinScore = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const data = await api.get('/api/applications', { kind: TRACKED_KINDS, sort: 'appliedAt', ...params, pageSize: PAGE_SIZE, page }, { signal });
    total = data.total;
    if (Number.isInteger(data.aiMinScore)) aiMinScore = data.aiMinScore;
    for (const row of data.rows) rows.set(row.id, row);
    if (data.rows.length === 0 || rows.size >= total) break;
  }
  return { rows: [...rows.values()], total, aiMinScore };
}
