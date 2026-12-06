/** A link or an email address found in a job description. */
export interface FoundContact {
  kind: 'link' | 'email';
  value: string;
  /** For a link, the text the description shows for it, when that is not the address itself. */
  text?: string;
}

/**
 * The job sites' own hosts and their asset hosts: their links say nothing about the employer (spec section 9). LinkedIn adds only
 * its asset host, licdn.com. Its own address, linkedin.com, stays a lead: a LinkedIn post often links to the opening's own page
 * there, which is where the owner can apply. lnkd.in, its link shortener, stays too, as it hides the employer's own page.
 */
const SITE_HOSTS = ['naukri.com', 'naukimg.com', 'indeed.com', 'wellfound.com', 'angel.co', 'licdn.com'];
/** A link to one of the page's own files (an image, a style sheet, a script) is no lead. */
const ASSET_PATH = /\.(png|jpe?g|gif|svg|webp|ico|css|js)$/i;
/** Addresses a description shows as an example, not as a way to write to anyone. */
const PLACEHOLDER_DOMAINS = new Set(['example.com', 'example.org', 'example.net', 'domain.com', 'email.com', 'test.com', 'company.com', 'yourcompany.com']);
const PLACEHOLDER_NAMES = new Set(['yourname', 'name', 'xyz', 'abc', 'username', 'email', 'youremail']);
const TRAILING = /[.,;:!?)\]}'"]+$/;
const MAX_TEXT = 200;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** An address as a browser reads it: ASCII tabs and line breaks taken out wherever they are, and the ends trimmed. */
const asBrowserReads = (raw: string): string => raw.replace(/[\t\n\r]/g, '').trim();

/**
 * A link as it is kept and compared: the address a browser makes of it (its parsed href), or undefined when that is not an
 * http or https address. `ht<tab>tps://x.in` is `https://x.in/`, so the dashboard can open it, and one address written two
 * ways is one link.
 */
export function normalizeLink(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(asBrowserReads(raw));
  } catch {
    return undefined;
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
}

/** The link as kept (its parsed href), or undefined when it is not an http or https address worth listing. */
function linkValue(raw: string): string | undefined {
  const written = asBrowserReads(raw).replace(TRAILING, '');
  const href = normalizeLink(written.toLowerCase().startsWith('www.') ? `https://${written}` : written);
  if (href === undefined) return undefined;
  const url = new URL(href);
  const host = url.hostname.toLowerCase();
  if (SITE_HOSTS.some((site) => host === site || host.endsWith(`.${site}`))) return undefined;
  if (ASSET_PATH.test(url.pathname)) return undefined;
  return href;
}

/**
 * One plain address and nothing else: a local part, one `@`, and a domain whose last label is two or more letters
 * (`react@18.2.0` is a version, not an address). Spaces, a second address after a `;` or `,`, a display name, or angle
 * brackets make it something else, which a mail program could read as more than one recipient.
 */
const PLAIN_ADDRESS = /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i;

export function isPlainAddress(value: string): boolean {
  return PLAIN_ADDRESS.test(value);
}

/** The address as kept, in lower case, or undefined for a placeholder or anything but one plain address. */
function emailValue(raw: string): string | undefined {
  const value = raw.trim().replace(TRAILING, '').toLowerCase();
  if (!isPlainAddress(value)) return undefined;
  const at = value.lastIndexOf('@');
  if (PLACEHOLDER_NAMES.has(value.slice(0, at)) || PLACEHOLDER_DOMAINS.has(value.slice(at + 1))) return undefined;
  return value;
}

/** A mailto's address part with its % escapes decoded, or undefined when one is malformed. */
function mailtoAddress(href: string): string | undefined {
  try {
    return decodeURIComponent(href.slice('mailto:'.length).split('?')[0] ?? '');
  } catch {
    return undefined;
  }
}

/** A link's own text, when it says something other than the address (the trailing slash a parsed bare host gets aside). */
function linkText(text: string | undefined, value: string): string | undefined {
  if (text === undefined) return undefined;
  const clean = squash(text);
  if (clean === '' || clean.length > MAX_TEXT) return undefined;
  const bare = (s: string) => s.toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
  return bare(clean) === bare(value) ? undefined : clean;
}

const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const MARK = '\u0000';
/** In order: an anchor's placeholder, a markdown link, an http(s) address, a www. address, an email address. */
const TOKENS = new RegExp(
  [
    `${MARK}(\\d+)${MARK}`,
    '\\[([^\\]\\n]{1,200})\\]\\((https?:\\/\\/[^\\s)]+)\\)',
    '(https?:\\/\\/[^\\s<>"\'\\u0000]+)',
    '(?<![\\w@./])(www\\.[a-z0-9-]+(?:\\.[a-z0-9-]+)+[^\\s<>"\'\\u0000]*)',
    '([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+)',
  ].join('|'),
  'gi',
);

/**
 * A job description as plain text, for an email written about the job: the site's own text when it gave one, else its markup
 * with scripts and styles dropped, block ends as line breaks, tags removed, and entities decoded; runs of spaces become one and
 * runs of blank lines one blank line.
 */
export function descriptionText(input: { html?: string; text?: string }): string {
  const raw =
    input.text !== undefined && input.text.trim() !== ''
      ? input.text
      : decodeEntities(
          (input.html ?? '')
            .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
            .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n')
            .replace(/<[^>]*>/g, ' '),
        );
  return raw
    .split('\n')
    .map((line) => line.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Every link and email address a job description holds, in the order it shows them (spec section 9): the description's own
 * links (`href`s and `mailto:`s) and the addresses written in its text, markdown links included. Only http and https links
 * are kept, as the addresses a browser makes of them (normalizeLink), without the job sites' own and the page's own files;
 * addresses are kept in lower case, without placeholders and version strings. A `mailto:` that cannot be decoded is passed
 * over alone. Each kind and value comes once, with the first text seen for it.
 */
export function extractContacts(input: { html?: string; text?: string }): FoundContact[] {
  const anchors: Array<{ href: string; text: string }> = [];
  let flat = '';
  if (input.html) {
    const withMarks = input.html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(ANCHOR, (_whole, attributes: string, inner: string) => {
        const match = HREF.exec(attributes);
        const href = decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '');
        anchors.push({ href, text: decodeEntities(inner.replace(/<[^>]*>/g, ' ')) });
        return ` ${MARK}${anchors.length - 1}${MARK} `;
      })
      .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, '\n')
      .replace(/<[^>]*>/g, ' ');
    flat += decodeEntities(withMarks);
  }
  if (input.text) flat += `\n${input.text}`;

  const found: FoundContact[] = [];
  const seen = new Set<string>();
  const add = (kind: FoundContact['kind'], value: string | undefined, text?: string) => {
    if (value === undefined || seen.has(`${kind}:${value}`)) return;
    seen.add(`${kind}:${value}`);
    const shown = kind === 'link' ? linkText(text, value) : undefined;
    found.push(shown === undefined ? { kind, value } : { kind, value, text: shown });
  };
  for (const match of flat.matchAll(TOKENS)) {
    const [, anchorIndex, mdText, mdUrl, url, www, email] = match;
    if (anchorIndex !== undefined) {
      const anchor = anchors[Number(anchorIndex)];
      if (anchor === undefined) continue;
      if (/^mailto:/i.test(anchor.href)) {
        // A mailto with a bad % escape cannot be read: it is passed over, and the description's other contacts are kept. One
        // that lists several addresses (split by commas, or semicolons as some mail programs write them) gives each.
        const address = mailtoAddress(anchor.href);
        for (const part of address?.split(/[;,]/) ?? []) add('email', emailValue(part));
      } else {
        add('link', linkValue(anchor.href), anchor.text);
      }
    } else if (mdUrl !== undefined) {
      add('link', linkValue(mdUrl), mdText);
    } else if (url !== undefined) {
      add('link', linkValue(url));
    } else if (www !== undefined) {
      add('link', linkValue(www));
    } else if (email !== undefined) {
      add('email', emailValue(email));
    }
  }
  return found;
}
