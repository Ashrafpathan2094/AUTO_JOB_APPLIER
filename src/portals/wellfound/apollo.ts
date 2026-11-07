import type { Page } from 'playwright';

/**
 * Wellfound's pages are built with Next.js and Apollo: the server puts every object the page shows in
 * `__NEXT_DATA__.props.pageProps.apolloState.data`, one entry per object keyed `<Type>:<id>`, with references between them as
 * `{ __ref: '<Type>:<id>' }` (seen 2026-11-06 and 2026-11-07). Jobs are read from there, never from the cards' markup.
 */
export type ApolloData = Record<string, Record<string, unknown>>;

const NEXT_DATA = /<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The Apollo entries of a `__NEXT_DATA__` text, or `{}` when it has none or does not parse. */
export function apolloFromNextData(raw: string): ApolloData {
  try {
    const data = (JSON.parse(raw) as { props?: { pageProps?: { apolloState?: { data?: unknown } } } })?.props?.pageProps?.apolloState?.data;
    return isRecord(data) ? entriesFromJson(JSON.stringify(data)) : {};
  } catch {
    return {};
  }
}

/** The Apollo entries of a saved page, or `{}` when it has none or they do not parse. */
export function apolloFromHtml(html: string): ApolloData {
  const match = NEXT_DATA.exec(html);
  return match ? apolloFromNextData(match[1]) : {};
}

function entriesFromJson(raw: string): ApolloData {
  try {
    const data = JSON.parse(raw) as unknown;
    if (!isRecord(data)) return {};
    const entries: ApolloData = {};
    for (const [key, value] of Object.entries(data)) if (isRecord(value)) entries[key] = value;
    return entries;
  } catch {
    return {};
  }
}

/**
 * The Apollo entries of the page now in the browser: the server's, with the live Apollo cache over them. Role and job pages come
 * with their data; the jobs feed and the applications page fetch theirs after loading, so it is only in the cache (seen
 * 2026-11-07). `{}` when the page has neither.
 */
export async function readApollo(page: Page): Promise<ApolloData> {
  // Runs in the browser: no named functions here (tsx rewrites them with a helper the page lacks).
  const read = await page
    .evaluate(() => {
      const raw = document.getElementById('__NEXT_DATA__')?.textContent ?? '';
      const client = (window as unknown as { __APOLLO_CLIENT__?: { cache?: { extract?: () => unknown } } }).__APOLLO_CLIENT__;
      let cache = '';
      try {
        const extracted = client?.cache?.extract?.();
        cache = extracted === undefined ? '' : JSON.stringify(extracted);
      } catch {
        cache = '';
      }
      return { raw, cache };
    })
    .catch(() => ({ raw: '', cache: '' }));
  return { ...(read.raw === '' ? {} : apolloFromNextData(read.raw)), ...(read.cache === '' ? {} : entriesFromJson(read.cache)) };
}

/** Every entry of one type, in the order the page holds them. */
export function entriesOf(data: ApolloData, typename: string): Array<Record<string, unknown>> {
  return Object.values(data).filter((entry) => entry.__typename === typename);
}

/** The id a reference names (`{ __ref: 'JobListing:123' }` gives `'123'`), or undefined for anything else. */
export function refId(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.__ref !== 'string') return undefined;
  const colon = value.__ref.indexOf(':');
  return colon > 0 && colon < value.__ref.length - 1 ? value.__ref.slice(colon + 1) : undefined;
}
