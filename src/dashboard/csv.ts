export type CsvCell = string | number | boolean | null | undefined;

/** The characters a spreadsheet reads as the start of a formula, when a text cell begins with one. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One cell as RFC 4180 writes it: text with a comma, a quote, or a line break is wrapped in double quotes, with quotes
 * doubled. A text cell that begins with `=`, `+`, `-`, or `@` (or a tab or carriage return) gets a single quote in front, so
 * a spreadsheet shows it as text instead of running it as a formula. Numbers and booleans are written as they are, and
 * nothing at all for null.
 */
export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A header and rows as CSV text: lines end with CRLF, as RFC 4180 has it. */
export function toCsv(header: readonly string[], rows: ReadonlyArray<readonly CsvCell[]>): string {
  return [header, ...rows].map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
