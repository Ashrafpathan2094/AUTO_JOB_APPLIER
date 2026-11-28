import { redactContacts } from '../core/contacts';
import { extractContacts } from '../core/jd-contacts';

/** A post's text as the AI reads it, with the addresses and links it held in numbered order. */
export interface Placeholders {
  text: string;
  emails: string[];
  links: Array<{ value: string; text?: string }>;
}

/** In order: a markdown link, an http(s) address, a www. address, an email address (the shapes extractContacts reads in text). */
const TOKENS = new RegExp(
  [
    '\\[([^\\]\\n]{1,200})\\]\\((https?:\\/\\/[^\\s)]+)\\)',
    '(https?:\\/\\/[^\\s<>"\']+)',
    '(?<![\\w@./])(www\\.[a-z0-9-]+(?:\\.[a-z0-9-]+)+[^\\s<>"\']*)',
    '([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+)',
  ].join('|'),
  'gi',
);
/** What a sentence puts after a bare link or address without being part of it. */
const TRAILING = /[.,;:!?)\]}'"]+$/;

/**
 * A post's text with each address and link replaced by a number (`[email 1]`, `[link 1]`), so the AI can say which one an
 * opening uses without ever reading it. The same address or link twice is one number; whatever else looks like an address or
 * a phone number is redacted (`[email]`, `[phone]`). LinkedIn's own links (`lnkd.in`, `linkedin.com`) count as links here.
 * The numbers follow the order the addresses and links first appear in, and `emails` and `links` list them in that order.
 */
export function withPlaceholders(text: string): Placeholders {
  const emails: string[] = [];
  const links: Array<{ value: string; text?: string }> = [];
  const replaced = text.replace(TOKENS, (whole, mdText: string | undefined, mdUrl: string | undefined, url: string | undefined, www: string | undefined, email: string | undefined) => {
    if (email !== undefined) {
      const found = extractContacts({ text: email }).find((contact) => contact.kind === 'email');
      if (found === undefined) return whole;
      let number = emails.indexOf(found.value) + 1;
      if (number === 0) number = emails.push(found.value);
      return `[email ${number}]`;
    }
    const bare = mdUrl !== undefined ? whole : (url ?? www ?? '');
    const tail = mdUrl !== undefined ? '' : (TRAILING.exec(bare)?.[0] ?? '');
    const body = bare.slice(0, bare.length - tail.length);
    const found = extractContacts({ text: body }).find((contact) => contact.kind === 'link');
    // A link the contacts reader leaves out (a job site's own, a file of a page) is still not shown to the AI.
    if (found === undefined) return `[link]${tail}`;
    let index = links.findIndex((link) => link.value === found.value);
    if (index === -1) {
      links.push(found.text === undefined ? { value: found.value } : { value: found.value, text: found.text });
      index = links.length - 1;
    }
    return `[link ${index + 1}]${tail}`;
  });
  return { text: redactContacts(replaced), emails, links };
}
