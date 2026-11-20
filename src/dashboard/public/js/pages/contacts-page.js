// The Links and Emails pages: the links and the email addresses found in the descriptions of the jobs the tool read, on every
// site, one row per value with the jobs that held it. A link opens in a new tab with no referrer and an address as mailto;
// any other value is shown as text and never becomes a link.
//
// The Emails page lists the addresses the owner added by hand too, and each address's place in the emailing: Remove takes one
// out of it, Put back gives it back, Delete takes an address added by hand off the list, and Add email adds addresses. Its
// views are the addresses in play and the removed ones. An address goes to this computer's own server and nowhere else.

import { api, createLoader, queryOf } from '../api.js';
import { bindAddress } from '../address.js';
import { chip, siteChip } from '../components/chip.js';
import { button, selectControl } from '../components/controls.js';
import { emptyState, errorCard } from '../components/empty.js';
import { skeleton } from '../components/skeleton.js';
import { DataTable } from '../components/table.js';
import { toast } from '../components/toast.js';
import { el, fill, icon, keepFocus, uid } from '../dom.js';
import { exactTime, number, plural, relativeTime } from '../format.js';
import { detailHref } from '../router.js';
import { rangeLabel, rangeParams, siteParams, state } from '../state.js';

const PAGE_SIZES = [25, 50, 100];
const DEFAULT_PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 250;
const SKELETON_ROWS = 8;
const SHOWN_JOBS = 3;
const WEB_ADDRESS = /^https?:\/\//i;
const ONE_ADDRESS = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[a-z0-9-]{2,}$/i;

/** The Emails page's views, kept in the address as `state`: the addresses in play (the default) and the removed ones. */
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
    title: 'Your template asks for a company, role, or name this address was added without: add it again with it, or give the placeholder fallback words',
  },
  removed: { label: 'Removed', tone: 'neutral', title: 'No email is written or sent to it. Put back gives it back.' },
  sent: { label: 'Sent', tone: 'ok', title: 'Emailed: each address gets one email, ever' },
  rejected: { label: 'Address refused', tone: 'danger', title: 'Gmail refused this address for good, so it is never emailed' },
  unknown: { label: 'Unknown', tone: 'warn', title: 'Its email may have gone out, so it is never sent again' },
};

const encoder = new TextEncoder();
const bytesOf = (value) => encoder.encode(JSON.stringify(value)).length;

/**
 * The requests that carry `addresses`, as lists: at most 100 addresses each, and each body, with `extra` beside the addresses,
 * no larger than the server takes.
 */
function requestsOf(addresses, extra) {
  const base = bytesOf({ ...extra, addresses: [] });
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

const COPY = {
  link: {
    noun: 'link',
    nouns: 'links',
    column: 'Link',
    search: 'Search links',
    note: 'Links found in the descriptions of the jobs the tool read, on every site: application forms, company pages, briefs. A link opens in a new tab.',
    emptyTitle: 'No links found yet',
    emptyText: 'Each run reads the description of every job it takes up and keeps the links it holds here.',
    emptyIcon: 'links',
  },
  email: {
    noun: 'email address',
    nouns: 'email addresses',
    column: 'Address',
    search: 'Search email addresses',
    note: 'Email addresses found in the descriptions of the jobs the tool read, on every site, and the ones you add by hand. They stay on this computer and never go to an AI; the tool writes to them only from the panel above, when you press Send all.',
    emptyTitle: 'No email addresses found yet',
    emptyText: 'Each run reads the description of every job it takes up and keeps the addresses it holds here, and Add email adds your own.',
    emptyIcon: 'emails',
  },
};

/**
 * Mounts the page for one kind: `link` or `email`. For the email kind, `onChanged()` is called after an address was removed,
 * put back, added, or deleted, so the panel above reads its counts again; the page returns `setGoing(going)`, for the panel to
 * say whether emails are being written or sent.
 */
export function mountContacts(root, ctx, { kind, onChanged }) {
  const copy = COPY[kind];
  const emails = kind === 'email';
  const { signal } = ctx;
  const loader = createLoader(signal);
  let data = { rows: [], total: 0, page: 1, pageSize: DEFAULT_PAGE_SIZE };
  let loaded = false;
  let searchTimer = 0;
  let queryKey = null;
  /** Emails are being written or sent, as the panel says: every change to an address waits for Stop. */
  let going = false;
  /** How many addresses the Removed view holds, under the same search, site, and dates. */
  let removedTotal = 0;
  /** The addresses whose Remove, Put back, or Delete is on its way. */
  const busy = new Set();
  /** Remove all shown, or Add, is on its way. */
  let removingAll = false;
  let adding = false;

  const address = bindAddress(ctx, {
    range: true,
    site: true,
    read: (query) => {
      const page = Number(query.get('page'));
      const size = Number(query.get('pageSize'));
      return {
        q: (query.get('q') ?? '').trim().slice(0, 200),
        state: emails && VIEWS.includes(query.get('state')) ? query.get('state') : 'active',
        page: Number.isInteger(page) && page >= 1 ? page : 1,
        pageSize: PAGE_SIZES.includes(size) ? size : DEFAULT_PAGE_SIZE,
      };
    },
    write: (view) => ({
      q: view.q || undefined,
      state: view.state === 'active' ? undefined : view.state,
      page: view.page > 1 ? view.page : undefined,
      pageSize: view.pageSize === DEFAULT_PAGE_SIZE ? undefined : view.pageSize,
    }),
    onView: (view, source) => {
      if (source === 'address' && search.value.trim() !== view.q) search.value = view.q;
      if (keyOf(view) !== queryKey) void load();
    },
  });
  const keyOf = (view) => [view.q, view.state, view.page, view.pageSize].join('|');
  const params = () => ({
    kind,
    ...rangeParams(),
    ...siteParams(),
    search: address.view.q || undefined,
    // In play is the list's default, so only the Removed view names its state.
    state: address.view.state === 'active' ? undefined : address.view.state,
    page: address.view.page,
    pageSize: address.view.pageSize,
  });

  async function copyValue(value) {
    try {
      await navigator.clipboard.writeText(value);
      toast.ok('Copied to the clipboard.');
    } catch {
      toast({ tone: 'danger', title: 'Could not copy', message: 'Select the text and copy it yourself.' });
    }
  }

  function valueCell(row) {
    const isLink = kind === 'link' && WEB_ADDRESS.test(row.value);
    const isMail = kind === 'email' && ONE_ADDRESS.test(row.value);
    const main = isLink
      ? el('a', { class: 'contact__value', href: row.value, target: '_blank', rel: 'noopener noreferrer', title: row.value, text: row.value })
      : isMail
        ? el('a', { class: 'contact__value', href: 'mailto:' + row.value, title: row.value, text: row.value })
        : el('span', { class: 'contact__value', title: row.value, text: row.value });
    return el('div', { class: 'contact' }, [main, row.text ? el('span', { class: 'contact__text muted', title: row.text, text: row.text }) : null]);
  }

  /** An address added by hand: the mark, and the role, the company, and the person's name typed with it. */
  function addedItem(added) {
    const job = [added.role, added.company ? 'at ' + added.company : ''].filter(Boolean).join(' ');
    return el('li', { class: 'contact__job contact__job--added' }, [
      chip('Added by hand', { title: 'You added this address on this page' }),
      job ? el('span', { class: 'contact__added', title: job, text: job }) : null,
      added.name ? el('span', { class: 'contact__added muted', title: 'Name of the person: ' + added.name, text: added.name }) : null,
    ]);
  }

  function jobsCell(row) {
    const shown = row.jobs.slice(0, SHOWN_JOBS);
    const more = row.jobs.length - shown.length;
    return el('ul', { class: 'contact__jobs' }, [
      row.added ? addedItem(row.added) : null,
      ...shown.map((job) =>
        el('li', { class: 'contact__job' }, [
          siteChip(job.site),
          el('a', { href: detailHref(job.applicationId), title: job.title || 'Untitled job', text: job.title || 'Untitled job' }),
          job.company ? el('span', { class: 'muted', title: job.company, text: 'at ' + job.company }) : null,
        ]),
      ),
      more > 0 ? el('li', { class: 'muted', text: 'and ' + number(more) + ' more' }) : null,
    ]);
  }

  // ---------------------------------------------------------------- changing an address (the email kind)

  /** The list and the panel read again, after a change to the addresses. */
  async function changed() {
    onChanged?.();
    await load({ quiet: true });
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

  /** Runs one row's change, its buttons held while it goes, then reads the list and the panel again. */
  async function changeRow(row, work) {
    if (going || busy.has(row.value)) return;
    busy.add(row.value);
    table.updateRow(row.value, row);
    try {
      await work();
    } catch (error) {
      if (!signal.aborted) toast({ tone: 'danger', title: 'That did not work', message: error.message });
    } finally {
      busy.delete(row.value);
    }
    if (!signal.aborted) await changed();
  }

  const setRemoved = (row, removed) =>
    changeRow(row, async () => {
      const result = await api.post('/api/emails/remove', { addresses: [row.value], removed }, { signal });
      const refusal = result.refused[0];
      if (refusal) toast({ tone: 'warn', title: removed ? 'Not removed' : 'Not put back', message: `${refusal.address}: ${refusal.why}` });
      else toast.ok(removed ? `${row.value} is removed: no email is written or sent to it.` : `${row.value} is back in the emailing.`);
    });

  function deleteRow(row) {
    if (going || busy.has(row.value)) return;
    const found = row.jobs.length > 0 ? '\n\nA job description holds it too, so it stays on the list, as found there.' : '';
    const ok = window.confirm(`Delete ${row.value}, which you added by hand?\n\nThe company, role, and name typed with it go, and so does any email written for it and not sent.${found}`);
    if (!ok) return;
    void changeRow(row, async () => {
      const result = await api.post('/api/emails/delete', { addresses: [row.value] }, { signal });
      const refusal = result.refused[0];
      if (refusal) toast({ tone: 'warn', title: 'Not deleted', message: `${refusal.address}: ${refusal.why}` });
      else toast.ok(`${row.value} is deleted.`);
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

  const columns = [
    { key: 'value', label: copy.column, min: 260, render: valueCell, skeleton: () => skeleton({ width: 220, height: 16 }) },
    // On the Emails page the count and the first time give way first in a narrow window, so the actions keep their room.
    { key: 'count', label: 'Jobs', width: 64, ...(emails ? { optional: true, priority: 10 } : {}), render: (row) => el('span', { class: 'num', text: number(row.jobs.length) }) },
    { key: 'jobs', label: 'Found in', min: emails ? 220 : 260, render: jobsCell, skeleton: () => skeleton({ width: 180, height: 16 }) },
    {
      key: 'first',
      label: 'First found',
      width: 112,
      ...(emails ? { optional: true, priority: 20 } : {}),
      render: (row) => el('span', { class: 'muted', title: exactTime(row.firstSeenAt), text: relativeTime(row.firstSeenAt) }),
    },
    {
      key: 'copy',
      label: 'Copy',
      width: 96,
      render: (row) => button({ text: 'Copy', iconName: 'copy', small: true, label: 'Copy ' + row.value, onClick: () => copyValue(row.value) }),
      skeleton: () => skeleton({ width: 64, height: 24 }),
    },
    ...(emails ? [{ key: 'action', label: 'Emailing', width: 200, render: actionCell, skeleton: () => skeleton({ width: 72, height: 24 }) }] : []),
  ];

  const table = new DataTable({
    caption: kind === 'link' ? 'Links found in job descriptions' : 'Email addresses found in job descriptions or added by hand',
    columns,
    getKey: (row) => row.value,
    density: state.get('density'),
    // A row opens the first job that held the value.
    onOpen: (row) => {
      if (row.jobs[0]) window.location.hash = detailHref(row.jobs[0].applicationId);
    },
  });
  state.subscribe('density', (value) => table.setDensity(value), { signal });

  const search = el('input', {
    type: 'search',
    class: 'input',
    placeholder: copy.search,
    'aria-label': copy.search,
    autocomplete: 'off',
    spellcheck: 'false',
    value: address.view.q,
    dataset: { pageSearch: '' },
  });
  const commitSearch = () => {
    window.clearTimeout(searchTimer);
    address.set({ q: search.value.trim(), page: 1 }, { replace: true });
  };
  search.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(commitSearch, SEARCH_DEBOUNCE_MS);
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && search.value !== '') {
      event.stopPropagation();
      search.value = '';
      commitSearch();
    }
  });
  signal.addEventListener('abort', () => window.clearTimeout(searchTimer), { once: true });

  const exportButton = button({
    text: 'Export',
    iconName: 'download',
    small: true,
    onClick: () => {
      const { page, pageSize, ...filters } = params();
      const link = el('a', { href: `/api/contacts${queryOf({ ...filters, format: 'csv' })}`, download: `contacts-${kind}.csv` });
      document.body.append(link);
      link.click();
      link.remove();
      toast.info(`Exporting ${plural(data.total, copy.noun, copy.nouns)} as a CSV file.`);
    },
  });

  // ---------------------------------------------------------------- the Emails page's views, Remove all shown, and Add email

  const viewButtons = new Map();
  const views = emails
    ? el(
        'div',
        { class: 'segmented', role: 'group', 'aria-label': 'Show' },
        VIEWS.map((key) => {
          const control = el('button', { type: 'button', class: 'segmented__btn', 'aria-pressed': 'false', on: { click: () => address.set({ state: key, page: 1 }) } }, key === 'active' ? 'In play' : 'Removed (0)');
          viewButtons.set(key, control);
          return control;
        }),
      )
    : null;

  const removeAllButton = button({ text: 'Remove all', small: true, onClick: () => void removeAllShown() });
  removeAllButton.hidden = true;

  /** Every row the search and the view list, on every page. */
  async function allRows() {
    const { page, pageSize, ...filters } = params();
    const rows = [];
    for (let next = 1; ; next += 1) {
      const result = await api.get('/api/contacts', { ...filters, page: next, pageSize: ROWS_PER_READ }, { signal });
      rows.push(...result.rows);
      if (result.rows.length === 0 || next * ROWS_PER_READ >= result.total) return rows;
    }
  }

  // Every address the search lists in play is read, and the ones Remove takes are removed, after a confirmation that says how
  // many; the others (emailed, refused by Gmail, or never written to) stay as they are.
  async function removeAllShown() {
    if (going || removingAll) return;
    removingAll = true;
    renderControls();
    let outcome = null;
    try {
      const rows = await allRows();
      const removable = rows.filter((row) => REMOVABLE.has(row.outreach)).map((row) => row.value);
      const others = rows.length - removable.length;
      if (removable.length === 0) {
        toast.info(`None of the ${plural(rows.length, 'address', 'addresses')} shown can be removed: each was emailed already, refused by Gmail, or is never written to.`);
        return;
      }
      const rest = others > 0 ? `\n\nThe other ${number(others)} shown cannot be removed: emailed already, refused by Gmail, or never written to.` : '';
      const ok = window.confirm(
        `Remove ${plural(removable.length, 'address', 'addresses')} from the emailing?\n\nNo email is written for ${removable.length === 1 ? 'it' : 'them'}, and none is sent. Put back, in the Removed view, gives ${removable.length === 1 ? 'it' : 'them'} back.${rest}`,
      );
      if (!ok) return;
      outcome = await sendInParts('/api/emails/remove', removable, { removed: true });
    } catch (error) {
      if (!signal.aborted) toast({ tone: 'danger', title: 'Could not read the addresses', message: error.message });
      return;
    } finally {
      removingAll = false;
      renderControls();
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
      el('div', { class: 'add-email__actions' }, [addSubmit, button({ text: 'Cancel', onClick: () => closeForm() }), addNote]),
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
      refused.map(({ address: value, why }) => el('li', {}, [el('span', { class: 'add-email__address', text: value }), el('span', { class: 'muted', text: ': ' + why })])),
    );
  }

  function openForm() {
    form.hidden = false;
    addButton.setAttribute('aria-expanded', 'true');
    addressBox.focus();
  }

  /** Closes the form, emptied, and gives focus back to Add email. */
  function closeForm() {
    form.hidden = true;
    addButton.setAttribute('aria-expanded', 'false');
    for (const box of [addressBox, companyBox, roleBox, nameBox]) box.value = '';
    renderNameBox();
    addNote.textContent = '';
    showRefused([]);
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
    renderControls();
    addNote.textContent = sendable.length > ADDRESSES_PER_REQUEST ? `Adding ${number(sendable.length)} addresses in parts…` : '';
    let outcome = { answers: [], failure: null, unsent: [] };
    try {
      if (sendable.length > 0) outcome = await sendInParts('/api/emails/add', sendable, extra);
    } finally {
      adding = false;
      renderControls();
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
      closeForm();
    } else {
      addressBox.value = left.join('\n');
      renderNameBox();
      addNote.textContent = refused.length > 0 ? `${plural(refused.length, 'address was', 'addresses were')} not added, and ${refused.length === 1 ? 'stays' : 'stay'} in the box:` : '';
      showRefused(refused);
      addressBox.focus();
    }
    if (outcome.answers.length > 0) await changed();
  }

  /** The views' pressed state and the Removed count, Remove all shown, and Add, as the list and the panel now stand. */
  function renderControls() {
    if (!emails) return;
    for (const [key, control] of viewButtons) {
      control.setAttribute('aria-pressed', String(address.view.state === key));
      if (key === 'removed') control.textContent = `Removed (${number(removedTotal)})`;
    }
    removeAllButton.hidden = address.view.state !== 'active' || data.total === 0;
    removeAllButton.lastElementChild.textContent = removingAll ? 'Removing…' : `Remove all ${number(data.total)} shown`;
    removeAllButton.disabled = going || removingAll;
    removeAllButton.title = going ? PRESS_STOP : 'Take every address this search lists out of the emailing, after you confirm it';
    addSubmit.disabled = going || adding;
    addSubmit.lastElementChild.textContent = adding ? 'Adding…' : 'Add';
    if (going) addSubmit.title = PRESS_STOP;
    else addSubmit.removeAttribute('title');
  }

  const summary = el('span', { class: 'toolbar__note', 'aria-live': 'polite' });
  const note = el('p', { class: 'page-note' });
  const footerHost = el('div', { class: 'table-footer', hidden: true });
  root.replaceChildren(
    el('div', { class: 'apps' }, [
      el('p', { class: 'page-note', text: copy.note }),
      el('div', { class: 'toolbar' }, [
        views,
        el('div', { class: 'toolbar__search', role: 'search' }, [icon('search'), search]),
        summary,
        emails ? removeAllButton : null,
        emails ? addButton : null,
        exportButton,
      ]),
      emails ? form : null,
      note,
      el('div', { class: 'table-card' }, [table.element, footerHost]),
    ]),
  );
  renderControls();

  function renderFooter() {
    const { total, page, pageSize } = data;
    if (total === 0) {
      footerHost.hidden = true;
      return;
    }
    const first = (page - 1) * pageSize + 1;
    const last = Math.min(total, page * pageSize);
    const size = selectControl({
      label: 'Rows per page',
      small: true,
      value: String(pageSize),
      options: PAGE_SIZES.map((value) => ({ value: String(value), label: `${value} per page` })),
      onChange: (value) => address.set({ pageSize: Number(value), page: 1 }),
    });
    const move = (to) => {
      address.set({ page: to });
      ctx.shell.main.scrollTop = 0;
    };
    const previous = button({ text: 'Previous', iconName: 'chevron', small: true, onClick: () => move(page - 1), disabled: page <= 1 });
    previous.querySelector('.icon').classList.add('icon--prev');
    const next = button({ text: 'Next', iconName: 'chevron', small: true, onClick: () => move(page + 1), disabled: last >= total });
    next.append(next.querySelector('.icon'));
    footerHost.hidden = false;
    keepFocus(footerHost, () =>
      footerHost.replaceChildren(
        el('span', { class: 'num', 'aria-live': 'polite', text: `${number(first)}-${number(last)} of ${number(total)}` }),
        el('div', { class: 'table-footer__group' }, [size, previous, next]),
      ),
    );
  }

  function emptyMessage() {
    const { q } = address.view;
    if (q !== '') {
      const clear = () => {
        search.value = '';
        address.set({ q: '', page: 1 });
      };
      return emptyState({ icon: 'search', title: `No ${copy.noun} matches "${q}"`, text: 'Clear the search to see them all.', actions: [button({ text: 'Clear search', variant: 'primary', onClick: clear })] });
    }
    const limited = Object.keys(rangeParams()).length > 0;
    const further = limited ? ' Choose All in the date range to look further back.' : '';
    if (emails && address.view.state === 'removed') {
      return emptyState({ icon: copy.emptyIcon, title: 'No address is removed', text: 'An address you remove shows here, and Put back gives it back to the emailing.' + further });
    }
    return emptyState({
      icon: copy.emptyIcon,
      title: copy.emptyTitle,
      text: copy.emptyText + further,
    });
  }

  async function load({ quiet = false } = {}) {
    if (signal.aborted) return;
    const view = address.view;
    queryKey = keyOf(view);
    const limited = Object.keys(rangeParams()).length > 0;
    note.textContent = limited ? 'Date range: ' + rangeLabel(state.get('range')) + '. Found first in that period.' : 'All time.';
    if (!quiet || !loaded) table.setLoading(SKELETON_ROWS);
    try {
      const result = await loader.run(async (s) => {
        // In play, the Removed view's count is read beside the list, under the same search, site, and dates.
        const [list, removed] = await Promise.all([
          api.get('/api/contacts', params(), { signal: s }),
          emails && view.state === 'active' ? api.get('/api/contacts', { ...params(), state: 'removed', page: 1, pageSize: 1 }, { signal: s }) : null,
        ]);
        return { list, removed: removed === null ? list.total : removed.total };
      });
      if (result === null) return;
      data = result.value.list;
      if (emails) removedTotal = result.value.removed;
      loaded = true;
      const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
      if (data.total > 0 && view.page > lastPage) {
        address.set({ page: lastPage }, { replace: true });
        return;
      }
      summary.textContent = plural(data.total, copy.noun, copy.nouns);
      exportButton.disabled = data.total === 0;
      renderControls();
      if (data.rows.length > 0) table.setRows(data.rows);
      else table.setMessage(emptyMessage());
      renderFooter();
    } catch (error) {
      if (quiet && loaded) return;
      loaded = false;
      summary.textContent = '';
      footerHost.hidden = true;
      table.setMessage(errorCard({ title: 'Could not load the ' + copy.nouns, message: error.message, onRetry: () => load() }));
    }
  }

  state.subscribe('range', () => (address.view.page > 1 ? address.set({ page: 1 }, { replace: true }) : load()), { signal });
  state.subscribe('site', () => (address.view.page > 1 ? address.set({ page: 1 }, { replace: true }) : load()), { signal });
  ctx.onDataChanged(() => load({ quiet: true }));
  void load();

  return {
    update(route) {
      address.sync(route);
    },
    /** Emails are being written or sent (or no longer are): the buttons that change an address wait, and the list is read again when it ends. */
    setGoing(value) {
      if (!emails || value === going) return;
      const ended = going && !value;
      going = value;
      renderControls();
      if (loaded && data.rows.length > 0) table.setRows(data.rows);
      if (ended) void load({ quiet: true });
    },
    unmount() {
      table.destroy();
    },
  };
}
