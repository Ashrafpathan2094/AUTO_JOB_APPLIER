/**
 * Text as a keyboard types it. The models write look-alike characters no keyboard has: a non-breaking hyphen in "full-stack",
 * a long dash between clauses, curly quotes, a narrow no-break space before a unit, the one-character ellipsis. A site's
 * search does not find "full-stack" behind a non-breaking hyphen, a font without the character shows a box in its place, and
 * the long dash marks a text as written by a machine. Each becomes the plain character; every other character, of any script,
 * is left as it is.
 */
export function plainTyped(text: string): string {
  return (
    text
      // Characters that take no room: the zero-width space, the word joiner, the byte order mark, the soft hyphen.
      .replace(/[\u{200B}\u{2060}\u{FEFF}\u{AD}]/gu, '')
      // The no-break space, the spaces of other widths, and the narrow no-break space.
      .replace(/[\u{A0}\u{2000}-\u{200A}\u{202F}\u{205F}]/gu, ' ')
      // The hyphen, the non-breaking hyphen, the figure dash, the en dash, and the minus sign.
      .replace(/[\u{2010}-\u{2013}\u{2212}]/gu, '-')
      // The long dash, with or without spaces around it, as a person types it.
      .replace(/ *[\u{2014}\u{2015}] */gu, ' - ')
      // Curly single quotes and apostrophes, then curly double quotes.
      .replace(/[\u{2018}-\u{201B}]/gu, "'")
      .replace(/[\u{201C}-\u{201F}]/gu, '"')
      // The one-character ellipsis.
      .replace(/\u{2026}/gu, '...')
  );
}
