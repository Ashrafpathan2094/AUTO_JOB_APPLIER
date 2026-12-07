// The Links, Emails, and Phones pages: the links, the email addresses, and the phone numbers found in the descriptions of the jobs
// the tool read, on every site, one row per value with the jobs that held it. A link opens in a new tab with no referrer, an
// address as mailto, and a phone number as tel (with a WhatsApp link when it has a country code), each built from the stored
// value only when it has the shape it should; any other value is shown as text and never becomes a link. The tool calls and
// messages no one: the links are the owner's to press.
//
// The Emails page lists the addresses the owner added by hand too, and adds its own parts from email-list.js: each address's
// place in the emailing, the In play and Removed views, Remove all shown, the line of what the list hides with Show all, and
// Add email. The Phones page adds the same kind of parts from whatsapp-list.js (each number's place in the WhatsApp messaging, and
// the In play and Removed views). The Links page builds none of them.

import { api, createLoader, queryOf } from '../api.js';
import { bindAddress } from '../address.js';
import { copyAction, exportAction, readEveryRow, tableBatchBar } from '../components/batch-actions.js';
import { siteChip } from '../components/chip.js';
import { button, selectControl } from '../components/controls.js';
import { emptyState, errorCard } from '../components/empty.js';
import { skeleton } from '../components/skeleton.js';
import { DataTable } from '../components/table.js';
import { toast } from '../components/toast.js';
import { el, icon, isHttps, keepFocus } from '../dom.js';
import { exactTime, number, plural, relativeTime } from '../format.js';
import { detailHref, hrefFor } from '../router.js';
import { rangeLabel, rangeParams, siteParams, state } from '../state.js';
import { addedLine, createEmailList, viewOfQuery } from './email-list.js';
import { createPhoneList } from './whatsapp-list.js';

const PAGE_SIZES = [25, 50, 100];
const DEFAULT_PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 250;
const SKELETON_ROWS = 8;
const SHOWN_JOBS = 3;
const WEB_ADDRESS = /^https?:\/\//i;
const ONE_ADDRESS = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[a-z0-9-]{2,}$/i;
// A stored phone number: a leading + and the digits of a number with its country code, or the digits alone (a toll-free or short local number). Only a value of this
// shape becomes a tel link, and only one with the + a WhatsApp link (wa.me wants the country code and no +).
const DIALLED = /^\+?\d{7,15}$/;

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
  phone: {
    noun: 'phone number',
    nouns: 'phone numbers',
    column: 'Number',
    search: 'Search phone numbers',
    note: 'Phone numbers found in the descriptions of the jobs the tool read, on every site: only numbers that are clearly phone numbers, not ids, salaries, or years. They stay on this computer and never go to an AI. A number written without a country code is taken as an Indian one (+91); the few that cannot be, a toll-free or a short local number, are listed as written with no WhatsApp link and get no message. The tool calls no one and messages a number only from the panel above, when you press Send; a number opens your phone app, and a WhatsApp link opens a chat only when you press it.',
    emptyTitle: 'No phone numbers found yet',
    emptyText: 'Each run reads the description of every job it takes up and keeps the phone numbers it holds here.',
    emptyIcon: 'phones',
  },
};

/**
 * Mounts the page for one kind: `link`, `email`, or `phone`. For the email kind, `onChanged()` is called after an address was removed,
 * put back, added, or deleted, so the panel above reads its counts again; the page returns `setGoing(going)`, for the panel to
 * say whether emails are being written or sent.
 */
export function mountContacts(root, ctx, { kind, onChanged }) {
  const copy = COPY[kind];
  const emails = kind === 'email';
  // The Emails and Phones pages list each value's place in their messaging, and keep the removed ones in a view of their own.
  const messaging = emails || kind === 'phone';
  const { signal } = ctx;
  const loader = createLoader(signal);
  let data = { rows: [], total: 0, page: 1, pageSize: DEFAULT_PAGE_SIZE };
  let loaded = false;
  let searchTimer = 0;
  let queryKey = null;

  const address = bindAddress(ctx, {
    range: true,
    site: true,
    read: (query) => {
      const page = Number(query.get('page'));
      const size = Number(query.get('pageSize'));
      return {
        q: (query.get('q') ?? '').trim().slice(0, 200),
        state: messaging ? viewOfQuery(query) : 'active',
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

  // The Emails page's own parts, joined to the list by what they read of it and what they ask of it (see createEmailList).
  const emailList = messaging
    ? (emails ? createEmailList : createPhoneList)({
        signal,
        view: () => address.view,
        showView: (view) => address.set({ state: view, page: 1 }),
        params,
        total: () => data.total,
        rows: () => data.rows,
        redrawRow: (row) => table.updateRow(row.value, row),
        redrawRows: () => {
          if (loaded && data.rows.length > 0) table.setRows(data.rows);
        },
        reload: () => load({ quiet: true }),
        commitSearch: () => {
          if (search.value.trim() !== address.view.q) commitSearch();
          else window.clearTimeout(searchTimer);
        },
        // The dashboard's own date range and site switch, as their buttons in the top bar set them; focus goes to the search box,
        // since Show all leaves with the line it is in.
        showAll: () => {
          window.clearTimeout(searchTimer);
          search.value = '';
          search.focus();
          state.set('range', { preset: 'all', from: null, to: null });
          state.set('site', 'all');
          address.set({ q: '', page: 1 });
        },
        onChanged,
      })
    : null;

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
    const isPhone = kind === 'phone' && DIALLED.test(row.value);
    const main = isLink
      ? el('a', { class: 'contact__value', href: row.value, target: '_blank', rel: 'noopener noreferrer', title: row.value, text: row.value })
      : isMail
        ? el('a', { class: 'contact__value', href: 'mailto:' + row.value, title: row.value, text: row.value })
        : isPhone
          ? el('a', { class: 'contact__value', href: 'tel:' + row.value, title: 'Call ' + row.value + ' with your phone app', text: row.value })
          : el('span', { class: 'contact__value', title: row.value, text: row.value });
    // A number with a country code can be opened in WhatsApp: wa.me wants its digits and no +.
    const chat = isPhone && row.value.startsWith('+')
      ? el('a', { class: 'contact__text', href: 'https://wa.me/' + row.value.slice(1), target: '_blank', rel: 'noopener noreferrer', title: 'Open a WhatsApp chat with ' + row.value + ' in a new tab', text: 'WhatsApp' })
      : null;
    return el('div', { class: 'contact' }, [main, row.text ? el('span', { class: 'contact__text muted', title: row.text, text: row.text }) : null, chat]);
  }

  /**
   * What a job of a row links to: the job's detail (a LinkedIn job's too), or for a LinkedIn post (which has no application, and
   * which the server marks with `post`) "post by <author>" as a link to the post on LinkedIn, in a new tab. A post whose address
   * is not https is shown as text, never as a link.
   */
  function jobLink(job) {
    if (!job.post) return el('a', { href: detailHref(job.applicationId), title: job.title || 'Untitled job', text: job.title || 'Untitled job' });
    const text = job.author ? 'post by ' + job.author : 'LinkedIn post';
    if (!isHttps(job.postUrl)) return el('span', { title: text, text });
    return el('a', { href: job.postUrl, target: '_blank', rel: 'noopener noreferrer', title: 'Search LinkedIn for the post in a new tab (LinkedIn gives no link to the post itself)' + (job.title ? '. Opening: ' + job.title : ''), text });
  }

  function jobsCell(row) {
    const shown = row.jobs.slice(0, SHOWN_JOBS);
    const more = row.jobs.length - shown.length;
    return el('ul', { class: 'contact__jobs' }, [
      row.added ? addedLine(row) : null,
      ...shown.map((job) =>
        el('li', { class: 'contact__job' }, [
          siteChip(job.site),
          jobLink(job),
          job.company ? el('span', { class: 'muted', title: job.company, text: 'at ' + job.company }) : null,
        ]),
      ),
      more > 0 ? el('li', { class: 'muted', text: 'and ' + number(more) + ' more' }) : null,
    ]);
  }

  const columns = [
    { key: 'value', label: copy.column, min: 260, csv: (row) => row.value, render: valueCell, skeleton: () => skeleton({ width: 220, height: 16 }) },
    // On the Emails page the count and the first time give way first in a narrow window, so the actions keep their room.
    { key: 'count', label: 'Jobs', width: 64, ...(messaging ?{ optional: true, priority: 10 } : {}), render: (row) => el('span', { class: 'num', text: number(row.jobs.length) }) },
    { key: 'jobs', label: 'Found in', min: messaging ? 220 : 260, csv: (row) => row.jobs.map((job) => job.title || 'Untitled job').join('; '), render: jobsCell, skeleton: () => skeleton({ width: 180, height: 16 }) },
    {
      key: 'first',
      label: 'First found',
      width: 112,
      csv: (row) => row.firstSeenAt,
      ...(messaging ? { optional: true, priority: 20 } : {}),
      render: (row) => el('span', { class: 'muted', title: exactTime(row.firstSeenAt), text: relativeTime(row.firstSeenAt) }),
    },
    {
      key: 'copy',
      label: 'Copy',
      width: 96,
      export: false,
      render: (row) => button({ text: 'Copy', iconName: 'copy', small: true, label: 'Copy ' + row.value, onClick: () => copyValue(row.value) }),
      skeleton: () => skeleton({ width: 64, height: 24 }),
    },
    ...(emailList ? [emailList.column] : []),
  ];

  const table = new DataTable({
    caption: kind === 'link' ? 'Links found in job descriptions' : kind === 'phone' ? 'Phone numbers found in job descriptions' : 'Email addresses found in job descriptions or added by hand',
    columns,
    getKey: (row) => row.value,
    density: state.get('density'),
    selectable: { label: (row) => row.value },
    // A row opens the first job that held the value; a LinkedIn post has no application, so its row opens its post on the Posts page.
    onOpen: (row) => {
      const job = row.jobs[0];
      if (!job) return;
      window.location.hash = job.post ? hrefFor(['posts', job.applicationId.replace(/^linkedin:/, '')]) : detailHref(job.applicationId);
    },
  });
  state.subscribe('density', (value) => table.setDensity(value), { signal });

  const bar = tableBatchBar({
    table,
    ctx,
    noun: copy.noun,
    nouns: copy.nouns,
    onDone: () => {
      onChanged?.();
      return load({ quiet: true });
    },
    matching: {
      total: () => data.total,
      readAll: () => {
        const { page, pageSize, ...filters } = params();
        return readEveryRow('/api/contacts', filters, { signal });
      },
    },
    actions: [
      ...(emailList?.batchActions() ?? []),
      copyAction({ value: (row) => row.value, label: 'Copy', what: kind === 'link' ? 'link' : kind === 'email' ? 'address' : 'number' }),
      exportAction({ table, filename: 'contacts-' + kind + '-selected.csv', noun: copy.noun, nouns: copy.nouns }),
    ],
  });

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

  const summary = el('span', { class: 'toolbar__note', 'aria-live': 'polite' });
  const note = el('p', { class: 'page-note' });
  const footerHost = el('div', { class: 'table-footer', hidden: true });
  root.replaceChildren(
    el('div', { class: 'apps' }, [
      el('p', { class: 'page-note', text: copy.note }),
      el('div', { class: 'toolbar' }, [
        emailList?.views,
        el('div', { class: 'toolbar__search', role: 'search' }, [icon('search'), search]),
        summary,
        emailList?.removeAllButton,
        emailList?.addButton,
        exportButton,
      ]),
      emailList?.hiddenNote,
      emailList?.form,
      note,
      el('div', { class: 'table-card' }, [table.element, footerHost]),
    ]),
  );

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
    if (emailList && address.view.state === 'removed') return emailList.emptyRemoved(further);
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
        const [list, removed, inPlay] = await Promise.all([api.get('/api/contacts', params(), { signal: s }), emailList?.countRemoved(s) ?? null, emailList?.countInPlay(s) ?? null]);
        return { list, removed: removed ?? list.total, inPlay };
      });
      if (result === null) return;
      data = result.value.list;
      emailList?.update(result.value.removed, result.value.inPlay);
      loaded = true;
      const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
      if (data.total > 0 && view.page > lastPage) {
        address.set({ page: lastPage }, { replace: true });
        return;
      }
      summary.textContent = plural(data.total, copy.noun, copy.nouns);
      // The selection is of this query: the search, the view, the range, or the site clears it; paging keeps it.
      const { page: ignoredPage, pageSize: ignoredSize, ...scope } = params();
      table.setQueryKey(JSON.stringify(scope));
      exportButton.disabled = data.total === 0;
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
    /** Emails or messages are being written or sent (or no longer are), as the panel says: see createEmailList and createPhoneList. */
    setGoing(going) {
      emailList?.setGoing(going);
      bar.refresh();
    },
    /** The Phones page: the numbers whose sent message went without the resume, for their chip. */
    setResumeFailed(numbers) {
      emailList?.setResumeFailed?.(numbers);
    },
    /** Reads the list again, quietly, after the panel changed a number. */
    reload: () => load({ quiet: true }),
    unmount() {
      table.destroy();
    },
  };
}
