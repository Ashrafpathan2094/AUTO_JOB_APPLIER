// What every table's batch bar shares: Copy and Export selected, the bar of a DataTable, reading every row a filter matches (for
// "Select all N that match"), and sending a long list to the server in parts.

import { api } from '../api.js';
import { download, toCsv } from '../csv.js';
import { plural } from '../format.js';
import { createBatchBar, MAX_MATCHING } from './batch-bar.js';

/** The most rows one list request gives (request-guard.ts MAX_PAGE_SIZE). */
const ROWS_PER_READ = 200;

/** The bar of a DataTable made `selectable`, in the content sheet of the page `ctx` is for. `onDone()` reads the page again after an action. */
export function tableBatchBar({ table, ctx, noun, nouns, actions, matching, onDone }) {
  return createBatchBar({
    selection: table.selection,
    signal: ctx.signal,
    host: ctx.shell.main,
    noun,
    nouns,
    actions,
    pageKeys: () => table.pageKeys(),
    getKey: table.getKey,
    matching,
    onDone,
    returnFocus: () => table.focusCurrent(),
  });
}

/**
 * Every row a list matches, page after page of 200, up to the most a batch takes: `path` and `params` as the page asks for its own
 * list (without `page` and `pageSize`). Answers the rows.
 */
export async function readEveryRow(path, params, { signal, rowsOf = (result) => result.rows } = {}) {
  const rows = [];
  for (let page = 1; rows.length < MAX_MATCHING; page += 1) {
    const result = await api.get(path, { ...params, page, pageSize: ROWS_PER_READ }, { signal });
    const list = rowsOf(result);
    rows.push(...list);
    if (list.length === 0 || page * ROWS_PER_READ >= result.total) break;
  }
  return rows;
}

/** Copy: the rows' main value, one per line, on the clipboard. `value(row)` is a string, a list of them, or nothing. */
export function copyAction({ value, label = 'Copy', what }) {
  return {
    key: 'copy',
    label,
    iconName: 'copy',
    keepSelection: true,
    title: `Copy the ${what} of the selected rows, one per line`,
    run: async (rows) => {
      const lines = rows.flatMap((row) => [value(row)].flat()).filter((line) => typeof line === 'string' && line !== '');
      if (lines.length === 0) return { message: `None of the selected rows has a ${what} to copy.` };
      try {
        await navigator.clipboard.writeText(lines.join('\n'));
      } catch {
        throw new Error('The browser would not let the page copy. Select the text and copy it yourself.');
      }
      return { message: `Copied ${plural(lines.length, 'line')} to the clipboard.` };
    },
  };
}

/** Export selected: the selected rows as a CSV file with the table's own columns (and its `exportExtra`), built here. */
export function exportAction({ table, filename, noun = 'row', nouns = 'rows' }) {
  return {
    key: 'export',
    label: 'Export selected',
    iconName: 'download',
    keepSelection: true,
    title: 'Download the selected rows as a CSV file, with the columns the table has',
    run: async (rows) => {
      const columns = table.exportColumns();
      const lines = rows.map((row) => columns.map((column) => column.value(row)));
      download(filename, toCsv(columns.map((column) => column.label), lines));
      return { message: `${plural(rows.length, noun, nouns)} saved as ${filename}.` };
    },
  };
}

/**
 * Sends `items` to `path` in parts. `partsOf(items)` splits them (each part holds at most what the server takes), `body(part)` is a
 * part's request body, and `merge` is told each answer. A failed part stops the rest: `failure` is its error and `unsent` the items
 * of it and those after it.
 */
export async function sendInParts({ path, parts, body, signal, onAnswer }) {
  for (let index = 0; index < parts.length; index += 1) {
    try {
      onAnswer(await api.post(path, body(parts[index]), { signal }));
    } catch (error) {
      return { failure: error, unsent: parts.slice(index).flat() };
    }
  }
  return { failure: null, unsent: [] };
}

/** Splits a list into runs of at most `size`. */
export function chunk(list, size) {
  const parts = [];
  for (let at = 0; at < list.length; at += size) parts.push(list.slice(at, at + size));
  return parts;
}

/**
 * The outcome of a batch that went in parts, for the bar: when a part failed, the items it and the parts after it held are counted
 * as passed over with the server's words, and when nothing at all was done the failure itself is thrown.
 */
export function withFailure(sent, outcome) {
  if (!sent.failure) return outcome;
  if (outcome.changed === 0 && outcome.passedOver.length === 0) throw sent.failure;
  const why = `not sent, the server said: ${sent.failure.message}`;
  return { changed: outcome.changed, passedOver: [...outcome.passedOver, ...sent.unsent.map(() => ({ why }))] };
}
