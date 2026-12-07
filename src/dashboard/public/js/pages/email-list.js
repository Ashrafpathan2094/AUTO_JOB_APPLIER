// The Emails page's own parts of its list (contacts-page.js builds them for the email kind only, never for Links): each
// address's place in the emailing, as a chip and the Remove, Put back, and Delete buttons of its Emailing column; the In play
// and Removed views; Remove all shown; the line that says how many addresses in play the date range, the site switch, or the
// search hides, with Show all; and the Add email form. A long list of addresses goes to the server in parts it takes. An
// address goes to this computer's own server and nowhere else.

import { api } from '../api.js';
import { sendInParts as sendBatch, withFailure } from '../components/batch-actions.js';
import { chip } from '../components/chip.js';
import { button } from '../components/controls.js';
import { emptyState } from '../components/empty.js';
import { skeleton } from '../components/skeleton.js';
import { toast } from '../components/toast.js';
import { el, fill, uid } from '../dom.js';
import { number, plural } from '../format.js';
import { siteName } from '../sites.js';
import { rangeLabel, state } from '../state.js';

/** The views, kept in the address as `state`: the addresses in play (the default) and the removed ones. */
const VIEWS = ['active', 'removed'];
/** The most addresses one request may carry, and the largest body the server takes (write-guard.ts MAX_ADDRESSES, MAX_BODY_BYTES). */
const ADDRESSES_PER_REQUEST = 100;
const MAX_REQUEST_BYTES = 16 * 1024;
/** The longest address the server takes (MAX_ADDRESS_CHARS): a longer one would fail its whole request, so it is never sent. */
const MAX_ADDRESS_CHARS = 254;
const TOO_LONG = 'longer than any email address (254 characters)';
/** The longest name, company, and role the server keeps (MAX_ADDED_NAME_CHARS and the others). */
const MAX_DETAIL_CHARS = { name: 80, company: 120, role: 160 };
/** The most rows one list request gives, for reading every row a search lists. */
const ROWS_PER_READ = 200;
/** Why the buttons that change an address wait: the server refuses every change while emails are being written or sent. */
const PRESS_STOP = 'Press Stop first';
const NAME_ALONE = 'A name goes with one address: type one address to give it a name';

/** The states Remove takes an address out of the emailing from (EmailOutreach.setRemoved): no email yet, or one written and not sent. */
const REMOVABLE = new Set(['waiting', 'needs_detail', 'draft', 'failed', 'skipped']);
/** The states of an address emailed, that may have been, or that is being: Delete keeps it, so it is never emailed twice. */
const WENT_OUT = new Set(['sent', 'unknown', 'sending']);
/** The chip of a state, where one helps. */
const STATE_CHIPS = {
  needs_detail: {
    label: 'Needs a detail',
    tone: 'warn',
    title:
      'Your template cannot be filled in for this address: it asks for a company, role, or name the address was added without, or the subject or body would come out empty or too long. Add the address again with the detail, or change the template.',
  },
  removed: { label: 'Removed', tone: 'neutral', title: 'No email is written or sent to it. Put back gives it back.' },
  sent: { label: 'Sent', tone: 'ok', title: 'Emailed: each address gets one email, ever' },
  rejected: { label: 'Address refused', tone: 'danger', title: 'Gmail refused this address for good, so it is never emailed' },
  unknown: { label: 'Unknown', tone: 'warn', title: 'Its email may have gone out, so it is never sent again' },
};

const encoder = new TextEncoder();
const bytesOf = (value) => encoder.encode(JSON.stringify(value)).length;

/**
 * The requests that carry `addresses`, as lists: at most 100 addresses each, and each body, with `extra` beside the addresses (under
 * the name `key`), no larger than the server takes.
 */
export function requestsOf(addresses, extra, key = 'addresses') {
  const base = bytesOf({ ...extra, [key]: [] });
  const parts = [];
  let part = [];
  let size = base;
  for (const address of addresses) {
    const own = bytesOf(address);
    if (part.length > 0 && (part.length >= ADDRESSES_PER_REQUEST || size + 1 + own > MAX_REQUEST_BYTES)) {
      parts.push(part);
      part = [];
      size = base;
    }
    size += (part.length > 0 ? 1 : 0) + own;
    part.push(address);
  }
  if (part.length > 0) parts.push(part);
  return parts;
}

/** The addresses typed in a box, split on line breaks, commas, semicolons, and spaces: each once, in lower case, as the server keeps them. */
function typedAddresses(text) {
  const addresses = new Set();
  for (const part of text.split(/[\s,;]+/)) {
    const address = part.trim().toLowerCase();
    if (address !== '') addresses.add(address);
  }
  return [...addresses];
}

/** The answers' `key` added up. */
const sumOf = (answers, key) => answers.reduce((sum, answer) => sum + (typeof answer[key] === 'number' ? answer[key] : 0), 0);

/** Refused addresses counted by why, one line each: "2 not removed: already emailed, or may have been". */
function refusalLines(refused, verb) {
  const byWhy = new Map();
  for (const { why } of refused) byWhy.set(why, (byWhy.get(why) ?? 0) + 1);
  return [...byWhy].map(([why, count]) => `${number(count)} ${verb}: ${why}`);
}

/** The view an address names: `state=removed`, or In play. */
export const viewOfQuery = (query) => (VIEWS.includes(query.get('state')) ? query.get('state') : 'active');

/**
 * The first line of an address added by hand in the Found in column: the mark, and the role, the company, and the person's name
 * typed with it. An address a job description holds too says so when the site switch hides that job (`foundToo` comes from
 * every site's lines).
 */
export function addedLine(row) {
  const { added } = row;
  const job = [added.role, added.company ? 'at ' + added.company : ''].filter(Boolean).join(' ');
  const elsewhere = row.foundToo === true && row.jobs.length === 0;
  return el('li', { class: 'contact__job contact__job--added' }, [
    chip('Added by hand', { title: 'You added this address on this page' }),
    job ? el('span', { class: 'contact__added', title: job, text: job }) : null,
    added.name ? el('span', { class: 'contact__added muted', title: 'Name of the person: ' + added.name, text: added.name }) : null,
    elsewhere
      ? el('span', { class: 'contact__added muted', title: 'A job description on a site the site switch hides holds this address too', text: 'Also in a job description on another site' })
      : null,
  ]);
}

/** The date range in the words of a confirmation: "the last 30 days", "all time", "12 Oct – 30 Oct". */
function rangeWords(range = state.get('range')) {
  if (range.preset === 'all') return 'all time';
  if (range.preset === 'custom') return rangeLabel(range);
  return 'the ' + rangeLabel(range).toLowerCase();
}

/**
 * Builds the Emails page's parts of the list. `list` is how they reach the list around them:
 *
 * - `signal`: the page's, which ends every request when the page is left.
 * - `view()`: the list's view now, its `state` being the view shown; `showView(state)` shows another.
 * - `params()`: the list's request now; `total()`: how many rows it lists; `rows()`: the rows it shows.
 * - `redrawRow(row)` and `redrawRows()`: draw one row, or every row, again; `reload()`: reads the list again, quietly.
 * - `commitSearch()`: takes the search as its box holds it now, not as it will a moment later.
 * - `showAll()`: empties the search and sets the dashboard's date range to All and its site switch to every site.
 * - `onChanged()`: an address was removed, put back, added, or deleted, so the panel above reads its counts again.
 *
 * Returns what the list places (`column`, `views`, `removeAllButton`, `addButton`, `hiddenNote`, `form`) and what it calls:
 * `countRemoved(signal)` and `countInPlay(signal)` as it reads its rows, `update(removedTotal, inPlayTotal)` when it has them,
 * `emptyRemoved(further)` for an empty Removed view, and `setGoing(going)` when the panel says whether emails are being written
 * or sent.
 */
export function createEmailList(list) {
  const { signal } = list;
  /** Emails are being written or sent, as the panel says: every change to an address waits for Stop. */
  let going = false;
  /** How many addresses the Removed view holds, under the same search, site, and dates. */
  let removedTotal = 0;
  /** In the In play view, how many addresses are in play with no search, site, or dates; null in the Removed view. */
  let inPlayTotal = null;
  /** The addresses whose Remove, Put back, or Delete is on its way. */
  const busy = new Set();
  /** Remove all shown, or Add, is on its way. */
  let removingAll = false;
  let adding = false;

  // ---------------------------------------------------------------- changing an address

  /** The list and the panel read again, after a change to the addresses. */
  async function changed() {
    list.onChanged?.();
    await list.reload();
  }

  /**
   * Sends `addresses` to `path` in requests of at most 100 (requestsOf), one after another, with `extra` in each. A request that
   * fails stops the rest: `failure` is its error, and `unsent` its addresses and those after it.
   */
  async function sendInParts(path, addresses, extra) {
    const parts = requestsOf(addresses, extra);
    const answers = [];
    for (let i = 0; i < parts.length; i += 1) {
      try {
        answers.push(await api.post(path, { ...extra, addresses: parts[i] }, { signal }));
      } catch (error) {
        return { answers, failure: error, unsent: parts.slice(i).flat() };
      }
    }
    return { answers, failure: null, unsent: [] };
  }

  /**
   * Runs one row's change, its buttons held while it goes, then reads the list and the panel again. The row is drawn again at the
   * end whether or not that reading worked, so its buttons are never left held.
   */
  async function changeRow(row, work) {
    if (going || busy.has(row.value)) return;
    busy.add(row.value);
    list.redrawRow(row);
    try {
      await work();
    } catch (error) {
      if (!signal.aborted) toast({ tone: 'danger', title: 'That did not work', message: error.message });
    } finally {
      busy.delete(row.value);
    }
    if (signal.aborted) return;
    await changed();
    // The row as the list now has it: read again when that worked, else as it was; gone from the list, nothing to draw.
    const now = list.rows().find((candidate) => candidate.value === row.value);
    if (now) list.redrawRow(now);
  }

  const setRemoved = (row, removed) =>
    changeRow(row, async () => {
      const result = await api.post('/api/emails/remove', { addresses: [row.value], removed }, { signal });
      const refusal = result.refused[0];
      if (refusal) toast({ tone: 'warn', title: removed ? 'Not removed' : 'Not put back', message: `${refusal.address}: ${refusal.why}` });
      else toast.ok(removed ? `${row.value} is removed: no email is written or sent to it.` : `${row.value} is back in the emailing.`);
    });

  // What Delete does is said the same whatever the site switch shows; the server, which reads every site's job descriptions,
  // says which addresses stay listed (`kept`). Gmail's refusal of an address outlasts a delete, so such a row is told so. A
  // no-reply or support kind of address a job description holds (`writesAsFound` false) is the owner's alone: deleted, it stays
  // listed only as a found address the page never writes to, its refusal by Gmail gone with it.
  function deleteRow(row) {
    if (going || busy.has(row.value)) return;
    const refusedByGmail = row.outreach === 'rejected';
    let stays;
    if (row.foundToo === true && row.writesAsFound !== true) stays = 'a job description holds it too, so it stays on the list as a found address, one the page never writes to';
    else if (refusedByGmail) stays = 'if a job description holds it too, it stays on the list, still refused by Gmail';
    else stays = 'if a job description holds it too, it stays on the list, removed, and Put back hands it to the AI';
    const ok = window.confirm(`Delete ${row.value}, which you added by hand?\n\nThe company, role, and name typed with it go, and so does any email written for it and not sent; ${stays}.`);
    if (!ok) return;
    void changeRow(row, async () => {
      const result = await api.post('/api/emails/delete', { addresses: [row.value] }, { signal });
      const refusal = result.refused[0];
      const kept = Array.isArray(result.kept) && result.kept.length > 0;
      if (refusal) toast({ tone: 'warn', title: 'Not deleted', message: `${refusal.address}: ${refusal.why}` });
      else if (!kept) toast.ok(`${row.value} is deleted.`);
      else if (refusedByGmail) toast.ok(`${row.value} is deleted. It stays on the list, still refused by Gmail, because a job description holds it too.`);
      else toast.ok(`${row.value} is deleted. It stays on the list, removed, because a job description holds it too: Put back hands it to the AI.`);
    });
  }

  function rowButton(text, label, title, onClick, held) {
    return button({ text, small: true, label, title: going ? PRESS_STOP : title, disabled: going || held, onClick });
  }

  /** The state of an address in the emailing, as a chip where one helps, and what can be done with it. */
  function actionCell(row) {
    const state = row.outreach ?? null;
    const mark = STATE_CHIPS[state];
    const held = busy.has(row.value);
    const parts = [mark ? chip(mark.label, { tone: mark.tone, title: mark.title }) : null];
    if (REMOVABLE.has(state)) {
      parts.push(rowButton('Remove', 'Remove ' + row.value, 'Take this address out of the emailing: no email is written or sent to it', () => setRemoved(row, true), held));
    } else if (state === 'removed') {
      parts.push(rowButton('Put back', 'Put back ' + row.value, 'Give this address back to the emailing', () => setRemoved(row, false), held));
    }
    if (row.added && !WENT_OUT.has(state)) {
      parts.push(rowButton('Delete', 'Delete ' + row.value, 'Delete this address you added, with any email written for it and not sent', () => deleteRow(row), held));
    }
    return el('div', { class: 'contact__actions' }, parts);
  }

  const column = { key: 'action', label: 'Emailing', width: 200, csv: (row) => row.outreach ?? '', render: actionCell, skeleton: () => skeleton({ width: 72, height: 24 }) };

  // ---------------------------------------------------------------- the batch bar's actions

  /** Remove or Put back for the rows selected: in requests of at most 100, the server passing over the ones it will not take. */
  async function removeBatch(rows, removed) {
    const answers = [];
    const sent = await sendBatch({
      path: '/api/emails/remove',
      parts: requestsOf(rows.map((row) => row.value), { removed }),
      body: (part) => ({ removed, addresses: part }),
      signal,
      onAnswer: (answer) => answers.push(answer),
    });
    return withFailure(sent, { changed: sumOf(answers, 'changed'), passedOver: answers.flatMap((answer) => answer.refused) });
  }

  /** Delete for the addresses added by hand among the rows, the others and the ones already emailed passed over. */
  async function deleteBatch(rows) {
    const mine = rows.filter((row) => row.added && !WENT_OUT.has(row.outreach));
    const passedOver = rows.filter((row) => !mine.includes(row)).map((row) => ({ why: row.added ? 'already emailed, or may have been' : 'not added by hand' }));
    if (mine.length === 0) return { changed: 0, passedOver };
    const answers = [];
    const sent = await sendBatch({
      path: '/api/emails/delete',
      parts: requestsOf(mine.map((row) => row.value), {}),
      body: (part) => ({ addresses: part }),
      signal,
      onAnswer: (answer) => answers.push(answer),
    });
    return withFailure(sent, { changed: sumOf(answers, 'deleted'), passedOver: [...passedOver, ...answers.flatMap((answer) => answer.refused)] });
  }

  const heldWhileGoing = () => (going ? PRESS_STOP : null);
  const batchActions = () => [
    { key: 'remove', label: 'Remove', title: 'Take these addresses out of the emailing: no email is written or sent to them', show: () => list.view().state === 'active', hold: heldWhileGoing, run: (rows) => removeBatch(rows, true) },
    { key: 'putBack', label: 'Put back', title: 'Give these addresses back to the emailing', show: () => list.view().state === 'removed', hold: heldWhileGoing, run: (rows) => removeBatch(rows, false) },
    {
      key: 'delete',
      label: 'Delete',
      iconName: 'close',
      title: 'Delete the addresses you added by hand, with any email written for them and not sent',
      undoable: false,
      hold: heldWhileGoing,
      confirm: (rows) => {
        const mine = rows.filter((row) => row.added && !WENT_OUT.has(row.outreach));
        const others = rows.length - mine.length;
        const rest = others > 0 ? ` The other ${number(others)} selected are not addresses you added by hand, or were emailed already, and stay.` : '';
        return `Delete ${plural(mine.length, 'address', 'addresses')} you added by hand? The company, role, and name typed with them go, and so does any email written and not sent; one a job description holds too stays on the list.${rest}`;
      },
      run: (rows) => deleteBatch(rows),
    },
  ];

  // ---------------------------------------------------------------- the views and Remove all shown

  const viewButtons = new Map();
  const views = el(
    'div',
    { class: 'segmented', role: 'group', 'aria-label': 'Show' },
    VIEWS.map((key) => {
      const control = el('button', { type: 'button', class: 'segmented__btn', 'aria-pressed': 'false', on: { click: () => list.showView(key) } }, key === 'active' ? 'In play' : 'Removed (0)');
      viewButtons.set(key, control);
      return control;
    }),
  );

  const removeAllButton = button({ text: 'Remove all', small: true, onClick: () => void removeAllShown() });
  removeAllButton.hidden = true;

  /** Every row the search and the view list, on every page. */
  async function allRows() {
    const { page, pageSize, ...filters } = list.params();
    const rows = [];
    for (let next = 1; ; next += 1) {
      const result = await api.get('/api/contacts', { ...filters, page: next, pageSize: ROWS_PER_READ }, { signal });
      rows.push(...result.rows);
      if (result.rows.length === 0 || next * ROWS_PER_READ >= result.total) return rows;
    }
  }

  /** What narrows the list, for a confirmation: the search words, the site, and the date range. */
  function narrowing() {
    const { q } = list.view();
    const site = state.get('site');
    return [q ? `search "${q}"` : null, site === 'all' ? 'every site' : siteName(site), rangeWords()].filter(Boolean).join(', ');
  }

  // Every address the search lists in play is read, and the ones Remove takes are removed, after a confirmation that says how
  // many and what narrows the list; the others (emailed, refused by Gmail, or never written to) stay as they are. The search is
  // taken as its box holds it at the press, not a moment later.
  async function removeAllShown() {
    if (going || removingAll) return;
    list.commitSearch();
    removingAll = true;
    render();
    let outcome = null;
    try {
      const rows = await allRows();
      const removable = rows.filter((row) => REMOVABLE.has(row.outreach)).map((row) => row.value);
      const others = rows.length - removable.length;
      if (removable.length === 0) {
        toast.info(`None of the ${plural(rows.length, 'address', 'addresses')} shown can be removed: each was emailed already, refused by Gmail, or is never written to.`);
        return;
      }
      const one = removable.length === 1;
      const which = others > 0 ? `${plural(removable.length, 'address', 'addresses')} of the ${number(rows.length)} shown` : `the ${plural(removable.length, 'address', 'addresses')} shown`;
      const rest = others > 0 ? `\n\nThe other ${number(others)} shown cannot be removed: emailed already, refused by Gmail, or never written to.` : '';
      const ok = window.confirm(
        `Remove ${which} (${narrowing()})? ${one ? 'It' : 'Each'} can be put back.\n\nNo email is written for ${one ? 'it' : 'them'}, and none is sent, while ${one ? 'it is' : 'they are'} removed: Put back is in the Removed view.${rest}`,
      );
      if (!ok) return;
      outcome = await sendInParts('/api/emails/remove', removable, { removed: true });
    } catch (error) {
      if (!signal.aborted) toast({ tone: 'danger', title: 'Could not read the addresses', message: error.message });
      return;
    } finally {
      removingAll = false;
      render();
    }
    if (signal.aborted) return;
    const refused = outcome.answers.flatMap((answer) => answer.refused);
    if (outcome.answers.length > 0) {
      toast({
        tone: refused.length > 0 ? 'warn' : 'ok',
        title: 'Addresses removed',
        message: `${plural(sumOf(outcome.answers, 'changed'), 'address', 'addresses')} removed.`,
        lines: refusalLines(refused, 'not removed'),
      });
    }
    if (outcome.failure) {
      toast({ tone: 'danger', title: 'That did not work', message: outcome.failure.message, lines: [`${plural(outcome.unsent.length, 'address was', 'addresses were')} not removed.`] });
    }
    await changed();
  }

  // ---------------------------------------------------------------- what the list hides

  // Write emails writes to every address in play, whatever the list shows, so the list says when it shows fewer, and Show all
  // undoes what narrows it with the dashboard's own date range and site switch.
  const hiddenText = el('span', { class: 'emails-hidden__text', 'aria-live': 'polite' });
  const showAllButton = button({ text: 'Show all', small: true, title: 'Empty the search, and set the date range to All and the site to every site', onClick: () => list.showAll() });
  const hiddenNote = el('div', { class: 'callout emails-hidden', hidden: true }, [hiddenText, showAllButton]);

  // ---------------------------------------------------------------- Add email

  const addButton = button({ text: 'Add email', iconName: 'plus', small: true, onClick: () => (form.hidden ? openForm() : closeForm()) });
  const field = (label, control, hint) => el('div', { class: 'field' }, [el('label', { class: 'field__label', for: control.id, text: label }), control, hint ?? null]);
  const lineBox = (max) => el('input', { type: 'text', id: uid('add-email'), class: 'input', maxlength: String(max), autocomplete: 'off', spellcheck: 'false' });
  const boxHint = el('p', { id: uid('add-email-hint'), class: 'hint', text: 'One or more: one to a line, or separated by commas, semicolons, or spaces.' });
  const addressBox = el('textarea', { id: uid('add-email'), class: 'input', rows: '4', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': boxHint.id });
  const companyBox = lineBox(MAX_DETAIL_CHARS.company);
  const roleBox = lineBox(MAX_DETAIL_CHARS.role);
  const nameBox = lineBox(MAX_DETAIL_CHARS.name);
  const nameHint = el('p', { id: uid('add-email-hint'), class: 'hint', text: NAME_ALONE, hidden: true });
  nameBox.setAttribute('aria-describedby', nameHint.id);
  const addSubmit = button({ text: 'Add', variant: 'primary', type: 'submit' });
  const addNote = el('p', { class: 'add-email__note', 'aria-live': 'polite' });
  const refusedList = el('ul', { class: 'add-email__refused', tabindex: '0', 'aria-label': 'Addresses not added, and why', hidden: true });
  const formTitle = el('h2', { id: uid('add-email-title'), class: 'add-email__title', text: 'Add email addresses' });
  const form = el(
    'form',
    {
      id: uid('add-email-form'),
      class: 'add-email',
      'aria-labelledby': formTitle.id,
      hidden: true,
      novalidate: true,
      on: {
        submit: (event) => {
          event.preventDefault();
          void submitAdd();
        },
        keydown: (event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          closeForm();
        },
      },
    },
    [
      formTitle,
      field('Email addresses', addressBox, boxHint),
      el('div', { class: 'form__row' }, [field('Company', companyBox), field('Role', roleBox), field('Name of the person', nameBox, nameHint)]),
      el('p', { class: 'hint', text: 'Company, role, and name are optional: they fill {company}, {role}, and {name} in your template. Adding an address again gives it these instead.' }),
      el('div', { class: 'add-email__actions' }, [addSubmit, button({ text: 'Cancel', onClick: () => closeForm({ empty: true }) }), addNote]),
      refusedList,
    ],
  );
  addButton.setAttribute('aria-controls', form.id);
  addButton.setAttribute('aria-expanded', 'false');

  /** The name box is for one address: with more typed, it is disabled and says why. */
  function renderNameBox() {
    const several = typedAddresses(addressBox.value).length > 1;
    nameBox.disabled = several;
    if (several) nameBox.title = NAME_ALONE;
    else nameBox.removeAttribute('title');
    nameHint.hidden = !several;
  }
  addressBox.addEventListener('input', renderNameBox);

  function showRefused(refused) {
    refusedList.hidden = refused.length === 0;
    fill(
      refusedList,
      refused.map(({ address, why }) => el('li', {}, [el('span', { class: 'add-email__address', text: address }), el('span', { class: 'muted', text: ': ' + why })])),
    );
  }

  function openForm() {
    form.hidden = false;
    addButton.setAttribute('aria-expanded', 'true');
    addressBox.focus();
  }

  /**
   * Closes the form and gives focus back to Add email. Only Cancel and an Add with nothing refused empty it (`empty`): Escape and
   * the Add email button keep what was typed, so one key never loses a long paste.
   */
  function closeForm({ empty = false } = {}) {
    form.hidden = true;
    addButton.setAttribute('aria-expanded', 'false');
    if (empty) {
      for (const box of [addressBox, companyBox, roleBox, nameBox]) box.value = '';
      renderNameBox();
      addNote.textContent = '';
      showRefused([]);
    }
    addButton.focus();
  }

  // The addresses go in requests of at most 100. Each refused one stays in the box with why under the form; with none refused
  // the form closes. A request that fails leaves its addresses and the ones after it in the box too.
  async function submitAdd() {
    if (adding || going) return;
    const typed = typedAddresses(addressBox.value);
    if (typed.length === 0) {
      addNote.textContent = 'Type one or more email addresses.';
      addressBox.focus();
      return;
    }
    const tooLong = typed.filter((value) => Array.from(value).length > MAX_ADDRESS_CHARS).map((value) => ({ address: value, why: TOO_LONG }));
    const sendable = typed.filter((value) => Array.from(value).length <= MAX_ADDRESS_CHARS);
    // An empty detail is left out of the request, never sent empty; a name only with one address.
    const extra = {};
    if (companyBox.value.trim() !== '') extra.company = companyBox.value.trim();
    if (roleBox.value.trim() !== '') extra.role = roleBox.value.trim();
    if (typed.length === 1 && nameBox.value.trim() !== '') extra.name = nameBox.value.trim();
    adding = true;
    render();
    addNote.textContent = sendable.length > ADDRESSES_PER_REQUEST ? `Adding ${number(sendable.length)} addresses in parts…` : '';
    let outcome = { answers: [], failure: null, unsent: [] };
    try {
      if (sendable.length > 0) outcome = await sendInParts('/api/emails/add', sendable, extra);
    } finally {
      adding = false;
      render();
    }
    if (signal.aborted) return;
    const refused = [...tooLong, ...outcome.answers.flatMap((answer) => answer.refused)];
    if (outcome.answers.length > 0 || (refused.length > 0 && !outcome.failure)) {
      toast({
        tone: refused.length > 0 ? 'warn' : 'ok',
        title: 'Add email',
        message: `${plural(sumOf(outcome.answers, 'added'), 'address', 'addresses')} added, ${number(sumOf(outcome.answers, 'updated'))} changed.`,
        lines: refused.length > 0 ? [`${plural(refused.length, 'address was', 'addresses were')} not added: the form says why.`] : [],
      });
    }
    if (outcome.failure) {
      toast({ tone: 'danger', title: 'That did not work', message: outcome.failure.message, lines: [`${plural(outcome.unsent.length, 'address was', 'addresses were')} not sent, and stay in the box.`] });
    }
    const left = [...refused.map((entry) => entry.address), ...outcome.unsent];
    if (left.length === 0) {
      closeForm({ empty: true });
    } else {
      addressBox.value = left.join('\n');
      renderNameBox();
      addNote.textContent = refused.length > 0 ? `${plural(refused.length, 'address was', 'addresses were')} not added, and ${refused.length === 1 ? 'stays' : 'stay'} in the box:` : '';
      showRefused(refused);
      addressBox.focus();
    }
    if (outcome.answers.length > 0) await changed();
  }

  // ---------------------------------------------------------------- what the list calls

  /**
   * The views' pressed state and the Removed count, the line of what the list hides, Remove all shown, and Add, as the list and
   * the panel now stand.
   */
  function render() {
    const shown = list.view().state;
    for (const [key, control] of viewButtons) {
      control.setAttribute('aria-pressed', String(shown === key));
      if (key === 'removed') control.textContent = `Removed (${number(removedTotal)})`;
    }
    const total = list.total();
    const hides = shown === 'active' && inPlayTotal !== null && total < inPlayTotal;
    hiddenNote.hidden = !hides;
    hiddenText.textContent = hides
      ? `Showing ${number(total)} of the ${plural(inPlayTotal, 'address', 'addresses')} in play: the date range, the site switch, or the search hides the rest. Write emails writes to every address in play, shown or not.`
      : '';
    removeAllButton.hidden = shown !== 'active' || total === 0;
    removeAllButton.lastElementChild.textContent = removingAll ? 'Removing…' : `Remove all ${number(total)} shown`;
    removeAllButton.disabled = going || removingAll;
    removeAllButton.title = going ? PRESS_STOP : 'Take every address this search lists out of the emailing, after you confirm it';
    addSubmit.disabled = going || adding;
    addSubmit.lastElementChild.textContent = adding ? 'Adding…' : 'Add';
    if (going) addSubmit.title = PRESS_STOP;
    else addSubmit.removeAttribute('title');
  }

  render();

  return {
    column,
    views,
    batchActions,
    removeAllButton,
    addButton,
    hiddenNote,
    form,
    /** In play, the Removed view's count, read beside the list under the same search, site, and dates; null in the Removed view. */
    countRemoved(requestSignal) {
      if (list.view().state !== 'active') return null;
      return api.get('/api/contacts', { ...list.params(), state: 'removed', page: 1, pageSize: 1 }, { signal: requestSignal }).then((result) => result.total);
    },
    /**
     * In play, while a search, a site, or dates narrow the list, the count of every address in play without them, read beside
     * the list; null otherwise (the list's own count is then that count, or, in the Removed view, not asked for).
     */
    countInPlay(requestSignal) {
      const { kind, from, to, site, search, state: view } = list.params();
      if (view !== undefined || (from === undefined && to === undefined && site === undefined && search === undefined)) return null;
      return api.get('/api/contacts', { kind, page: 1, pageSize: 1 }, { signal: requestSignal }).then((result) => result.total);
    },
    /**
     * The list has read its rows: `removed` is the Removed view's count, and `inPlay` countInPlay's, or null when the list's own
     * count is the count of every address in play.
     */
    update(removed, inPlay) {
      removedTotal = removed;
      inPlayTotal = list.view().state === 'active' ? (inPlay ?? list.total()) : null;
      render();
    },
    /** The empty Removed view; `further` says to choose All in the date range, when one is chosen. */
    emptyRemoved(further) {
      return emptyState({ icon: 'emails', title: 'No address is removed', text: 'An address you remove shows here, and Put back gives it back to the emailing.' + further });
    },
    /** Emails are being written or sent (or no longer are): the buttons that change an address wait, and the list is read again when it ends. */
    setGoing(value) {
      if (value === going) return;
      const ended = going && !value;
      going = value;
      render();
      list.redrawRows();
      if (ended) void list.reload();
    },
  };
}
