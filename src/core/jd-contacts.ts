/** A link, an email address, or a phone number found in a job description. */
export interface FoundContact {
  kind: 'link' | 'email' | 'phone';
  value: string;
  /**
   * For a link, the text the description shows for it, when that is not the address itself; for a phone number, how it was
   * written, when that is not the value.
   */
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

/** An anchor's text that is only a number (digits with spaces, dashes, dots, brackets, and a `+`). */
const PHONE_AS_TEXT = /^[\d\s+().-]{7,30}$/;

/** A phone number as the description wrote it, when that is not the value kept for it. */
function phoneText(text: string | undefined, value: string): string | undefined {
  if (text === undefined) return undefined;
  const clean = squash(text);
  return clean === '' || clean === value ? undefined : clean;
}

const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const MARK = '\u0000';
/**
 * In order: an anchor's placeholder, a markdown link, an http(s) address, a www. address, a WhatsApp address written without
 * http (`whatsapp://send?phone=...`, `wa.me/...`; it is a phone number and no link), an email address.
 */
const TOKENS = new RegExp(
  [
    `${MARK}(\\d+)${MARK}`,
    '\\[([^\\]\\n]{1,200})\\]\\((https?:\\/\\/[^\\s)]+)\\)',
    '(https?:\\/\\/[^\\s<>"\'\\u0000]+)',
    '(?<![\\w@./])(www\\.[a-z0-9-]+(?:\\.[a-z0-9-]+)+[^\\s<>"\'\\u0000]*)',
    '(whatsapp:\\/\\/send\\/?\\?[^\\s<>"\'\\u0000]+|(?<![\\w@./])(?:wa\\.me\\/|(?:api|web)\\.whatsapp\\.com\\/send\\/?\\?)[^\\s<>"\'\\u0000]+)',
    '([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+)',
  ].join('|'),
  'gi',
);

/** What a phone number found in a description is read from: where it stands in the text, its value, and how it was written. */
interface PhoneHit {
  index: number;
  value: string;
  written: string;
}

/** A run of digits that is no number anyone has: every digit the same, or each the next (or the last) of the one before, as `1234567890`. */
function isPlainDigitRun(digits: string): boolean {
  if (digits.length < 2) return false;
  if (/^(\d)\1+$/.test(digits)) return true;
  const steps = new Set<number>();
  for (let i = 1; i < digits.length; i += 1) steps.add((Number(digits[i]) - Number(digits[i - 1]) + 10) % 10);
  return steps.size === 1 && (steps.has(1) || steps.has(9));
}

/** True for a number whose last ten digits (all of them, when fewer) are all one digit or a plain sequence. */
const isPlaceholderNumber = (digits: string): boolean => isPlainDigitRun(digits.slice(-10));

/** An Indian mobile number's ten digits: it starts with 6, 7, 8, or 9. */
const isIndianMobile = (digits: string): boolean => /^[6-9]\d{9}$/.test(digits);

/**
 * The value of a number written without a country code: it is taken as an Indian number whenever it can be one. One leading `0`
 * (the trunk prefix) is dropped; when exactly ten digits remain, the value is `+91` and those ten digits. A mobile number after
 * `91` (twelve digits) is `+` and its digits. Any other run cannot be given a country code and comes back as written.
 * - `9820012345` is `+919820012345`, `6505550100` `+916505550100`;
 * - `09820012345` is `+919820012345`, `02240001234` `+912240001234`, `08041234567` `+918041234567`, `2212345678` `+912212345678`;
 * - `919820012345` is `+919820012345`;
 * - `18001234567` (a toll-free number), `41234567` (eight digits, no area code), and `912212345678` stay as they are;
 * - `1800123456` and `1860123456` (the ten-digit forms of a toll-free line and of a company's one number) stay as they are too:
 *   they are not anyone's phone, and no person is reached on them with a country code.
 * A value with a `+` is never given to this function: it names its own country and stays as written.
 */
export function withIndiaCode(digits: string): string {
  if (digits.length === 12 && digits.startsWith('91') && isIndianMobile(digits.slice(2))) return `+${digits}`;
  const national = digits.startsWith('0') ? digits.slice(1) : digits;
  if (/^18[06]0/.test(national)) return digits;
  return national.length === 10 ? `+91${national}` : digits;
}

/**
 * A number from the digits as dialled and whether a `+` was written: `+<digits>` for 8 to 15 digits after a `+`, as written;
 * without a `+`, withIndiaCode's value. Undefined for fewer than 7 or more than 15 digits, a number all one digit or a plain
 * sequence, or a `+` with fewer than 8 digits.
 */
function dialledValue(digits: string, plus: boolean): string | undefined {
  if (digits.length > 15 || digits.length < (plus ? 8 : 7) || isPlaceholderNumber(digits)) return undefined;
  return plus ? `+${digits}` : withIndiaCode(digits);
}

/**
 * The number a `tel:` address dials, or undefined. `tel:+91 98200 00000`, `tel:+91-98200-00000;ext=5` (the extension dropped),
 * `tel:09820000000` (`+919820000000`) and `tel:022-12345678` (`+912212345678`) are numbers; `tel:` alone, `tel:1800-CALL-NOW`
 * (a word in it), `tel:1234567890` (a plain sequence), and `tel:12345` (too short) are not.
 */
export function telNumber(href: string): { value: string; written: string } | undefined {
  const body = asBrowserReads(href);
  if (!/^tel:/i.test(body)) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(body.slice('tel:'.length));
  } catch {
    return undefined;
  }
  const written = (decoded.split(/[;?,]/)[0] ?? '').trim();
  if (!/^\+?[\d\s().-]+$/.test(written)) return undefined;
  const value = dialledValue(written.replace(/\D/g, ''), written.startsWith('+'));
  return value === undefined ? undefined : { value, written };
}

/**
 * The number a WhatsApp address names, as `+<country code and digits>`, or undefined. `https://wa.me/919820000000`,
 * `https://wa.me/919820000000?text=Hi`, `https://api.whatsapp.com/send?phone=919820000000&text=Hi`,
 * `https://web.whatsapp.com/send?phone=%2B919820000000` and `whatsapp://send?phone=919820000000` are numbers; `https://wa.me/message/ABC`
 * (no number), `https://wa.me/1234567890` (a plain sequence), and any address of another site are not. WhatsApp wants the country code, so a
 * number from one always has it.
 */
export function whatsappNumber(raw: string): string | undefined {
  const rest = asBrowserReads(raw).replace(/^(?:https?:\/\/(?:www\.)?|whatsapp:\/\/)/i, '');
  const match =
    /^wa\.me\/(?:\+|%2B)?(\d{8,15})(?!\d)/i.exec(rest) ?? /^(?:(?:api|web)\.whatsapp\.com\/)?send\/?\?(?:[^#]*&)?phone=(?:\+|%2B)?(\d{8,15})(?!\d)/i.exec(rest);
  return match === null ? undefined : dialledValue(match[1] ?? '', true);
}

/**
 * The value a number the owner wrote by hand is kept as (a settings line, a profile's phone), by the rule a `tel:` address is read
 * with: `+91 98200 12345` is `+919820012345`, `98200 12345` and `098200 12345` too. Undefined when it holds anything but digits and
 * the usual separators, or is not a number (too short or long, one digit repeated, a plain sequence).
 */
export function phoneValue(raw: string): string | undefined {
  return telNumber(`tel:${raw.trim()}`)?.value;
}

const NO_BREAK_SPACE = '\\u00a0';
/** The gap inside a number: one space or dash (or a dot, for the forms that allow it). */
const GAP = `[ ${NO_BREAK_SPACE}-]?`;
const DOT_GAP = `[ ${NO_BREAK_SPACE}.-]?`;
/**
 * The ten digits of a number written as one run or in the usual groups (5-5, 3-3-4, 4-3-3) with the given first digit. A 2-4-4
 * grouping is not one: `080 4123 4567` is a landline (a 0, a two-digit area code, eight digits).
 */
const tenDigits = (first: string): string =>
  [`${first}\\d{4}${GAP}\\d{5}`, `${first}\\d{2}${GAP}\\d{3}${GAP}\\d{4}`, `${first}\\d{3}${GAP}\\d{3}${GAP}\\d{3}`].join('|');
/**
 * Not directly after a letter, digit, `=`, `#`, `_`, or `+`, nor after a digit and a dash or dot, nor after a slash unless a digit
 * stands directly before that slash (`9820012345/9820012346`; `linkedin.com/jobs/view/4495795379` is a path).
 */
const PHONE_BEFORE = '(?<![A-Za-z0-9=#_+]|\\d[-.]|^/|[^\\d]/)';
/**
 * Not directly before a letter, digit, `=`, `#`, `_`, nor a dash or dot and a digit, nor a slash unless a digit, a `+`, or a space
 * and a digit follows it.
 */
const PHONE_AFTER = '(?![A-Za-z0-9=#_]|[.-]\\d|/(?![\\d+]|\\s\\d))';
/**
 * In order: a number with a `+` and a country code (8 to 15 digits), an Indian mobile number (ten digits from 6 to 9, after
 * `0`, `91`, `+91`, or `(+91)` or none), and any other national form (an area code, a middle group, and a last group). The last
 * is read as a number only with a cue word before it (see readPhone).
 */
const PHONE = new RegExp(
  `${PHONE_BEFORE}(?:(\\(?\\+(?:[ ${NO_BREAK_SPACE}.()-]{0,2}\\d){8,15})` +
    `|((?:(?:\\(\\s*\\+?91\\s*\\)|\\+91|91)[ ${NO_BREAK_SPACE}.-]?|0${GAP})?(?:${tenDigits('[6-9]')}))` +
    `|(\\(?0?\\d{2,4}\\)?${DOT_GAP}\\d{3,4}${DOT_GAP}\\d{3,5}))${PHONE_AFTER}`,
  'g',
);
/** The words that say a number is a phone number. */
const PHONE_CUE = /\b(?:call|contact|phone|ph|mobile|mob|cell|whatsapp|tel|telephone|helpline|reach\s+(?:us|me)\s+(?:at|on))\b/i;
/** The one-letter labels of a card (`M: ...`, `T: ...`, `P: ...`). */
const PHONE_LABEL = /(?<![A-Za-z])[MTP]\s*:/;
/** How far before a national number its cue word may stand, in characters. */
const CUE_REACH = 40;
/** What a digit run stands after when it is no phone number: an id, a reference, a registration, an amount. */
const NEVER_AFTER =
  /(?:\b(?:id|ref(?:erence)?|req(?:uisition)?|gst(?:in)?|cin|pan|pin(?:\s?code)?|pincode|rs|inr|usd|ctc|lpa|salary|job\s*(?:no|number|code))|[₹$])\.?[\s:#.–-]*(?:(?:no|number|id|code)\b\.?[\s:#.–-]*)*$/i;
/**
 * What an amount is followed by (`60000 per month`, `60000/month`, `9000000 INR`, `800000 lpa`). A slash makes an amount only
 * with a unit word after it, never with a digit, a `+`, or a space and a digit (`9820012345 / 9820012346`).
 */
const AMOUNT_AFTER =
  /^\s*(?:\/\s*(?:months?|mo|mon|years?|yrs?|annum|days?|hrs?|hours?|weeks?|wk|pm|pa|monthly|annual|yearly)\b|per\b|p\.?[ma]\b|lpa\b|k\b|inr\b|rs\b|usd\b|monthly\b|annum\b|yearly\b|a\s+(?:month|year)\b|ctc\b|₹)/i;

/** True for a digit run that is a year, a run of years, a year range, or a date (`2019-2024`, `12-05-2024`). */
function looksLikeDate(written: string, digits: string): boolean {
  return /^(?:(?:19|20)\d{2})+$/.test(digits) || /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(written);
}

/** The number a match of PHONE is, or undefined when what stands before or after it, or its digits, say it is no phone number. */
function readPhone(text: string, match: RegExpMatchArray): PhoneHit | undefined {
  const [written, plus, mobile] = match;
  const index = match.index ?? 0;
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const before = text.slice(lineStart, index);
  if (NEVER_AFTER.test(before) || AMOUNT_AFTER.test(text.slice(index + written.length, index + written.length + 16))) return undefined;
  const digits = written.replace(/\D/g, '');
  if (looksLikeDate(written, digits) || /^\d{2}000-\d{2}000$/.test(written)) return undefined;
  if (plus !== undefined) {
    const value = dialledValue(digits, true);
    return value === undefined ? undefined : { index, value, written };
  }
  const near = before.slice(-CUE_REACH);
  const cued = PHONE_CUE.test(near) || PHONE_LABEL.test(near);
  if (mobile !== undefined) {
    const ten = digits.slice(-10);
    // One bare run of ten digits ending in six or more zeros is a quantity (`7500000000 requests`), unless a cue word stands before it.
    if (isPlaceholderNumber(ten) || (/^[6-9]\d{9}$/.test(written) && /0{6}$/.test(written) && !cued)) return undefined;
    return { index, value: withIndiaCode(ten), written };
  }
  // Any other national form: a cue word within CUE_REACH characters before it, on its line, and 8 to 12 digits.
  if (digits.length < 8 || digits.length > 12 || !cued) return undefined;
  // Taken as an Indian number when it can be one (`(080) 4123 4567` is `+918041234567`); its digits as written when it cannot.
  return isPlaceholderNumber(digits) ? undefined : { index, value: withIndiaCode(digits), written };
}

/**
 * The phone numbers a text writes, in the order it writes them, each as `{ index, value, written }`. A number is kept only when
 * it is clearly one:
 * - with a `+` and a country code, 8 to 15 digits, groups split by spaces, dashes, dots, or brackets: `+91 98200 00000`,
 *   `(+91) 98200-00000`, `+44 20 7946 0000`;
 * - an Indian mobile number, ten digits starting 6 to 9, after `0`, `91`, `+91`, or none, written as one run or in groups of 5-5,
 *   3-3-4, 4-3-3, not part of a longer run of digits or token: `98200 00000`, `098200 00000`, `91-98200-00000`, `9820 000 000`.
 *   Ten digits in 3-3-4 groups with no prefix (`650-555-0100`, `982 001 2345`) are `+91` and the ten digits, as every number
 *   written without a country code is taken as an Indian one (withIndiaCode). Exceptions: a bare run of ten digits ending in six
 *   or more zeros (`7500000000 requests`) is a quantity unless a cue word (below) stands before it; a `0` before the ten digits is
 *   the trunk prefix and is dropped, so `08041234567` is `+918041234567`, while `080 4123 4567` (a 0, an area code, eight digits)
 *   is not one of these groupings and is read as the next form;
 *   two numbers joined by a slash (`9820012345/9820012346`, `9820012345 / 9820012346`) are two, while a slash before a unit word
 *   (`60000/month`) makes an amount and a slash after a letter (`/jobs/view/4495795379`) a path;
 * - any other national form only when `call`, `contact`, `phone`, `ph`, `mobile`, `mob`, `cell`, `whatsapp`, `tel`,
 *   `telephone`, `helpline`, `reach us at` (or an `M:`, `T:`, `P:` label) stands within 40 characters before it on its line:
 *   `Call 022-4000 1234` (`+912240001234`), `Ph. (080) 4123 4567` (`+918041234567`), `Contact: 2212345678` (`+912212345678`); with
 *   no cue, `022-4000 1234` is left out. Of these, a number that is not ten digits after one leading 0 is dropped (an eight-digit
 *   local number, a toll-free `1800 123 4567`) keeps its digits as written, with no country.
 * Never a phone number: a run after `id`, `job id`, `ref`, `req`, `gst`, `cin`, `pan`, `pin`, `pincode`, `rs`, `inr`, `usd`,
 * `ctc`, `lpa`, `salary`, `₹`, or `$` (`Job ID: 4495795379`, `Pin 400001`, `CTC 1200000`, `GST 27AAAAA0000A1Z5`, `₹ 9,00,000`); an
 * amount (`60000-80000 per month`); a year, a year range, or a date (`2019-2024`, `12-05-2024`); a number of one repeated
 * digit or a plain sequence (`9999999999`, `1234567890`); a digit run inside a longer token, such as an id in an address
 * (`/jobs/view/4495795379`, `?id=9820000000`). Text holding an address or an email address is read after taking them out (see
 * extractContacts). Values: a number written with a `+` as written (`+971 50 123 4567` is `+971501234567`); any other as
 * withIndiaCode gives it.
 */
export function phonesInText(text: string): PhoneHit[] {
  const found: PhoneHit[] = [];
  for (const match of text.matchAll(PHONE)) {
    const hit = readPhone(text, match);
    if (hit !== undefined) found.push(hit);
  }
  return found;
}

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
 *
 * Phone numbers come after those, in the order shown: the numbers of `tel:` and WhatsApp addresses (a WhatsApp link stays a
 * link too), and the numbers the text writes that are clearly phone numbers (see phonesInText). A number is kept as
 * `+<country code><digits>` or its digits, once whatever its spellings, with its `text` the way it was written when that differs.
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
    const shown = kind === 'link' ? linkText(text, value) : kind === 'phone' ? phoneText(text, value) : undefined;
    found.push(shown === undefined ? { kind, value } : { kind, value, text: shown });
  };
  // The phone numbers are added after the links and addresses, in the order the description shows them.
  const phones: PhoneHit[] = [];
  const addPhones = (index: number, text: string) => {
    for (const hit of phonesInText(text)) phones.push({ ...hit, index });
  };
  for (const match of flat.matchAll(TOKENS)) {
    const [, anchorIndex, mdText, mdUrl, url, www, whatsapp, email] = match;
    const at = match.index ?? 0;
    if (anchorIndex !== undefined) {
      const anchor = anchors[Number(anchorIndex)];
      if (anchor === undefined) continue;
      const dialled = telNumber(anchor.href);
      const chat = whatsappNumber(anchor.href);
      if (/^mailto:/i.test(anchor.href)) {
        // A mailto with a bad % escape cannot be read: it is passed over, and the description's other contacts are kept. One
        // that lists several addresses (split by commas, or semicolons as some mail programs write them) gives each.
        const address = mailtoAddress(anchor.href);
        for (const part of address?.split(/[;,]/) ?? []) add('email', emailValue(part));
      } else if (dialled !== undefined) {
        const shown = squash(anchor.text);
        phones.push({ index: at, value: dialled.value, written: PHONE_AS_TEXT.test(shown) ? shown : dialled.written });
      } else {
        add('link', linkValue(anchor.href), anchor.text);
        if (chat !== undefined) phones.push({ index: at, value: chat, written: chat });
        else if (!/^tel:/i.test(anchor.href)) addPhones(at, anchor.text);
      }
    } else if (mdUrl !== undefined) {
      add('link', linkValue(mdUrl), mdText);
      const chat = whatsappNumber(mdUrl);
      if (chat !== undefined) phones.push({ index: at, value: chat, written: chat });
      else addPhones(at, mdText);
    } else if (url !== undefined) {
      add('link', linkValue(url));
      const chat = whatsappNumber(url);
      if (chat !== undefined) phones.push({ index: at, value: chat, written: chat });
    } else if (www !== undefined) {
      add('link', linkValue(www));
    } else if (whatsapp !== undefined) {
      const chat = whatsappNumber(whatsapp);
      if (chat !== undefined) phones.push({ index: at, value: chat, written: chat });
    } else if (email !== undefined) {
      add('email', emailValue(email));
    }
  }
  // The text between the addresses, links, and anchors, which are blanked out so no digits of an address are read as a number.
  for (const hit of phonesInText(flat.replace(TOKENS, (whole) => ' '.repeat(whole.length)))) phones.push(hit);
  for (const hit of phones.sort((a, b) => a.index - b.index)) add('phone', hit.value, hit.written);
  return found;
}
