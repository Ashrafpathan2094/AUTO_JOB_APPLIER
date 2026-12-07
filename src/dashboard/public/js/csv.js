// CSV built in the browser, with the escaping of src/dashboard/csv.ts: a cell with a comma, a quote, or a line break is quoted, and a
// text cell that begins with =, +, -, or @ (or a tab or carriage return) gets a single quote in front so a spreadsheet shows it as
// text instead of running it as a formula. Lines end with CRLF.

const FORMULA_START = /^[=+\-@\t\r]/;

/** One cell as csv.ts writes it. Numbers and booleans as they are; nothing for null or undefined. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A header and rows as CSV text. */
export function toCsv(header, rows) {
  return [header, ...rows].map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** Saves text as a file the person downloads. */
export function download(filename, text, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
