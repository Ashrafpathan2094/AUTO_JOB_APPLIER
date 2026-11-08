import type { Page } from 'playwright';
import { withNameHelper } from '../../core/page-callback';
import { stripTerminalControls } from '../../core/terminal-text';

/** One application as the Applied tab of My jobs lists it. */
export interface MyJobsEntry {
  /** The job's key, the `jk` of its address: the same key the search reads. */
  jobKey: string;
  title: string;
  company: string;
  /** The status as Indeed words it, such as "Application viewed"; "Applied" when the card shows none. */
  status: string;
}

/** The longest text kept from a title, a company, or a status. */
const MAX_TEXT_CHARS = 200;
/** How far up from a job's link its card is looked for. */
const MAX_CARD_DEPTH = 8;

/**
 * The statuses Indeed's help pages list for My jobs, most telling first: a card can show its first status ("Applied")
 * beside a newer one, so the newer wins. A card text that reads as one of these, or starts with it, is that status.
 */
const KNOWN_STATUSES = ['Hired', 'Offer received', 'Not selected by employer', 'Interviewing', 'Application viewed', 'Applied'];
/**
 * Other wordings, tried on a card's short texts when it shows no known status, most telling first (hypotheses 2026-11-06:
 * the page was not seen).
 */
const STATUS_PATTERNS: readonly RegExp[] = [
  /\bhired\b/i,
  /offer received|\boffer\b/i,
  /not selected|no longer (under )?consider|reject/i,
  /interviewing|\binterview\b/i,
  /application viewed|viewed by employer|\bviewed\b/i,
  /no longer accepting|job (has )?closed|\bexpired\b/i,
  /application (submitted|sent)|\bsubmitted\b/i,
  /^applied\b/i,
];
/** The longest card text a status pattern is tried on: status labels are short, titles and company names often are not. */
const MAX_STATUS_CHARS = 40;

/** The status a card shows (see KNOWN_STATUSES and STATUS_PATTERNS), "Applied" when it shows none. */
function statusOf(texts: string[]): string {
  const lower = texts.map((text) => text.toLowerCase());
  for (const known of KNOWN_STATUSES) {
    const wanted = known.toLowerCase();
    if (lower.some((text) => text === wanted || text.startsWith(`${wanted} `))) return known;
  }
  const short = texts.filter((text) => text.length <= MAX_STATUS_CHARS);
  for (const pattern of STATUS_PATTERNS) {
    const match = short.find((text) => pattern.test(text));
    if (match) return /^applied\b/i.test(match) ? 'Applied' : match;
  }
  return 'Applied';
}

/** Text read from the page: terminal controls stripped, whitespace collapsed, cut short. */
function clean(text: string): string {
  return stripTerminalControls(text).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CHARS);
}

interface RawEntry {
  jobKey: string;
  title: string;
  texts: string[];
}

/**
 * Reads the applications the page lists (hypothesis 2026-11-06). A job is a link whose address carries `jk=`; its card is
 * the largest block around the link that holds no other job's link. The title is the link's text; the status is the most
 * telling status text in the card; the company is the first other short text in the card that is not a date, a status, or
 * the title. Nothing on the page is clicked. A page that cannot be read gives an empty list.
 */
export async function readMyJobsPage(page: Page): Promise<MyJobsEntry[]> {
  // The callback below runs in the browser. Its named functions are rewritten by tsx with a __name helper the page lacks,
  // so withNameHelper gives the callback its own.
  const raw = await page
    .evaluate(
      withNameHelper((arg) => {
        const keyOf = (anchor: HTMLAnchorElement): string => {
          try {
            return new URL(anchor.getAttribute('href') ?? '', location.href).searchParams.get('jk') ?? '';
          } catch {
            return '';
          }
        };
        const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="jk="]'));
        const keysIn = (root: Element): Set<string> => {
          const keys = new Set<string>();
          for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="jk="]'))) {
            const key = keyOf(anchor);
            if (key) keys.add(key);
          }
          return keys;
        };
        const seen = new Set<string>();
        const entries: Array<{ jobKey: string; title: string; texts: string[] }> = [];
        for (const anchor of anchors) {
          const jobKey = keyOf(anchor);
          if (!jobKey || seen.has(jobKey)) continue;
          seen.add(jobKey);
          let card: Element = anchor;
          for (let depth = 0; depth < arg.maxDepth; depth += 1) {
            const parent = card.parentElement;
            if (!parent || parent === document.body) break;
            const keys = keysIn(parent);
            if (keys.size > 1) break;
            card = parent;
          }
          const texts = Array.from(card.querySelectorAll('*'))
            .filter((el) => el.children.length === 0)
            .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
            .filter((text) => text !== '' && text.length <= 120);
          const title = ((anchor.textContent ?? '').trim() || anchor.getAttribute('aria-label') || '').replace(/\s+/g, ' ');
          entries.push({ jobKey, title, texts });
        }
        return entries;
      }),
      { maxDepth: MAX_CARD_DEPTH },
    )
    .catch(() => [] as RawEntry[]);

  const DATE_LIKE = /\b(ago|today|yesterday|applied on|on \w+ \d|\d{1,2} \w{3}|\w{3} \d{1,2}|\d{4})\b/i;
  return (raw as RawEntry[]).map((entry) => {
    const title = clean(entry.title) || 'Untitled job';
    // The title is the link's own text: a job called "Interview Coordinator" must not be read as a status.
    const texts = entry.texts.map(clean).filter((text) => text !== '' && text !== title);
    const status = statusOf(texts);
    // Only the card's status and the exact status words are passed over: a company called "Offer Solutions" is a company.
    const isStatus = (text: string) => text === status || KNOWN_STATUSES.some((known) => text.toLowerCase() === known.toLowerCase());
    const company = texts.find((text) => !isStatus(text) && !DATE_LIKE.test(text) && text.length <= 80) ?? 'Unknown';
    // "Applied on 3 Nov" says only that it was applied: the status keeps the plain word, not the date.
    return { jobKey: entry.jobKey.slice(0, 64), title, company, status: clean(status) };
  });
}
