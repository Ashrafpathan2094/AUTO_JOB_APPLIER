const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const PHONE_NUMBER = /\+?\d(?:[\s().-]{0,2}\d){9,}/g;

/** The bracketed words that stand for @ and . in an address written to dodge scrapers: [at], (at), {at}, [dot], (dot), {dot}. */
const AT_WORD = '(?:\\[\\s*at\\s*\\]|\\(\\s*at\\s*\\)|\\{\\s*at\\s*\\})';
const DOT_WORD = '(?:\\[\\s*dot\\s*\\]|\\(\\s*dot\\s*\\)|\\{\\s*dot\\s*\\})';
/**
 * An address in which @ or a dot is written as a bracketed word; the plain words " at " and " dot " are never read this way.
 * After a bracketed at, every label of the domain starts with a letter, so "call (at) 9.am" and "(at) 5.30pm" are not addresses.
 */
const BRACKETED_ADDRESS = new RegExp(
  `[A-Za-z0-9._%+-]+\\s*(?:${AT_WORD}\\s*[A-Za-z][A-Za-z0-9-]*(?:(?:\\s*${DOT_WORD}\\s*|\\.)[A-Za-z][A-Za-z0-9-]*)+|@\\s*[A-Za-z0-9-]+(?:(?:\\s*${DOT_WORD}\\s*|\\.)[A-Za-z0-9-]+)+)`,
  'gi',
);
const AT_WORDS = new RegExp(`\\s*${AT_WORD}\\s*`, 'gi');
const DOT_WORDS = new RegExp(`\\s*${DOT_WORD}\\s*`, 'gi');

/**
 * The text with each address written with a bracketed `[at]` or `[dot]` (or the round or curly forms, in any case, with or
 * without spaces) written plainly, so `hr [at] acme [dot] com` reads as `hr@acme.com`. Nothing else is changed.
 */
export function readBracketedAddresses(text: string): string {
  return text.replace(BRACKETED_ADDRESS, (whole) => {
    if (!new RegExp(`${AT_WORD}|${DOT_WORD}`, 'i').test(whole)) return whole;
    return whole.replace(AT_WORDS, '@').replace(DOT_WORDS, '.');
  });
}

/**
 * Text with anything that looks like an email address or a phone number (ten digits or more) replaced, for text that may hold
 * someone's contact details: an answer the tool gave, a job posting, or the owner's resume before it goes to an AI provider.
 * An address written with a bracketed `[at]` or `[dot]` is replaced too.
 */
export function redactContacts(text: string): string {
  return readBracketedAddresses(text).replace(EMAIL_ADDRESS, '[email]').replace(PHONE_NUMBER, '[phone]');
}

/** True when the text holds anything that looks like an email address or a phone number, as redactContacts would replace. */
export function hasContactDetails(text: string): boolean {
  const plain = readBracketedAddresses(text);
  return new RegExp(EMAIL_ADDRESS.source).test(plain) || new RegExp(PHONE_NUMBER.source).test(plain);
}
