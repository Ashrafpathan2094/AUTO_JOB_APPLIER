// What a profile refresh (`npm run refresh`) came to, in words, for the Health and Visibility pages: each result as a chip with
// what it means, what a Naukri refresh did to the resume headline, and a time with how long ago it was.

import { el } from '../dom.js';
import { exactTime, formatDateTime, humanize, number, relativeTime } from '../format.js';
import { chip } from './chip.js';

/** Each result in plain words, its tone, and what it means. */
const RESULTS = {
  refreshed: { text: 'Refreshed', tone: 'ok', title: 'Naukri recorded your profile as changed.' },
  visited: { text: 'Visited', tone: 'ok', title: 'The site was opened while you were logged in, which it counts as activity.' },
  unchanged: { text: 'Saved, not counted', tone: 'warn', title: "The headline was saved, but Naukri kept the profile's last-change time." },
  login_needed: { text: 'Login expired', tone: 'warn', title: 'The saved login has expired, so nothing was done.' },
  check_shown: { text: 'Stopped at a check', tone: 'warn', title: 'The site showed a check a person has to pass, so nothing was done.' },
  busy: { text: 'Left for later', tone: 'neutral', title: 'A run of the site was going, or its saved browser was open elsewhere. The next refresh tries again.' },
  failed: { text: 'Failed', tone: 'danger', title: 'Something went wrong.' },
};

/** A refresh's own line as a sentence: a capital first and a full stop last. */
export const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.');

/** A refresh's result as a chip. `detail` (the refresh's own line) joins the meaning in the tooltip. */
export function refreshResultChip(result, detail = null) {
  const known = RESULTS[result];
  const title = [known?.title, detail ? sentence(detail) : null].filter(Boolean).join(' ');
  return chip(known?.text ?? humanize(result), { tone: known?.tone ?? 'neutral', title: title || undefined });
}

const HEADLINE_CHANGES = {
  added_full_stop: 'Full stop added',
  removed_full_stop: 'Full stop taken away',
  saved_as_is: 'Saved as it was',
  not_changed: 'Not changed',
};

/** What a Naukri refresh did to the resume headline, in words. */
export const headlineChange = (change) => HEADLINE_CHANGES[change] ?? humanize(change);

/** A time as "15 Nov, 20:42 (2 h ago)", with the exact time as its title. `className` tones it, as text-warn does. */
export function whenNode(at, { className } = {}) {
  return el('span', { class: className, title: exactTime(at) }, [formatDateTime(at), ' ', el('span', { class: 'muted', text: '(' + relativeTime(at) + ')' })]);
}

/**
 * How many refreshes the last 7 days had: "None", "4", or, when some did not work, "8: 4 worked, 4 left for later". A refresh
 * left for later (a run of the site was going) is told apart from one that did not work.
 */
export function weekText({ all, worked, busy = 0 }) {
  if (all === 0) return 'None';
  if (all === worked) return number(all);
  const parts = [number(worked) + ' worked'];
  if (busy > 0) parts.push(number(busy) + ' left for later');
  const other = all - worked - busy;
  if (other > 0) parts.push(number(other) + ' did not work');
  return number(all) + ': ' + parts.join(', ');
}
