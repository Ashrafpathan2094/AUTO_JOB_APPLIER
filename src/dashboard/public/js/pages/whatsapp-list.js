// The Phones page's own parts of its list (contacts-page.js builds them for the phone kind only), as email-list.js does for the
// Emails page: each number's place in the WhatsApp messaging, as a chip, and the Remove and Put back buttons of its Messaging
// column, and the In play and Removed views. A number goes to this computer's own server and nowhere else.

import { api } from '../api.js';
import { sendInParts as sendBatch, withFailure } from '../components/batch-actions.js';
import { chip } from '../components/chip.js';
import { button } from '../components/controls.js';
import { emptyState } from '../components/empty.js';
import { skeleton } from '../components/skeleton.js';
import { toast } from '../components/toast.js';
import { el } from '../dom.js';
import { number } from '../format.js';
import { requestsOf, viewOfQuery } from './email-list.js';

export { viewOfQuery };

/** The views, kept in the address as `state`: the numbers in play (the default) and the removed ones. */
const VIEWS = ['active', 'removed'];
/** Why the buttons that change a number wait: the server refuses every change while messages are being written or sent. */
const PRESS_STOP = 'Press Stop first';

/** The states Remove takes a number out of the messaging from (WhatsAppOutreach.setRemoved): no message yet, or one written and not sent. */
const REMOVABLE = new Set(['waiting', 'draft', 'failed', 'skipped']);

/** The chip of each state of a number's message, in the tones of the Emails page's chips for the like states. */
export const STATES = {
  waiting: { label: 'Waiting', tone: 'neutral', title: 'No message is written yet: Write messages writes one' },
  draft: { label: 'Written', tone: 'info', title: 'The message is written and goes out when you press Send' },
  skipped: { label: 'Left out', tone: 'neutral', title: 'You left this message out: it is not sent until you press Send it' },
  sending: { label: 'Sending', tone: 'info', title: 'Being sent now' },
  sent: { label: 'Sent', tone: 'ok', title: 'Messaged: each number gets one message, ever' },
  failed: { label: 'Failed', tone: 'warn', title: 'Nothing was sent: the next Send tries it again' },
  not_on_whatsapp: { label: 'Not on WhatsApp', tone: 'danger', title: 'WhatsApp says this number is not on WhatsApp, so it is never messaged' },
  unknown: { label: 'May have been sent', tone: 'warn', title: 'Its message may have gone out, so it is never sent again' },
  removed: { label: 'Removed', tone: 'neutral', title: 'No message is written or sent to it. Put back gives it back.' },
};
/** A sent message whose resume did not go with it. */
export const SENT_WITHOUT_RESUME = { label: 'Sent without the resume', tone: 'warn', title: 'The message went out, but the resume could not be attached' };

/** The chip of a number that gets no message (its state is null), by the reason the server gives in the row's `noMessage`. */
const NO_MESSAGE = {
  own: { label: 'No message', tone: 'neutral', title: 'No message: the tool does not message your own number' },
  no_country_code: { label: 'No message', tone: 'neutral', title: 'No message: this number has no country code, so WhatsApp cannot be reached with it' },
};
/** A row the server gave no reason for (a server from before it did): the plain chip. */
const NO_MESSAGE_PLAIN = { label: 'No message', tone: 'neutral', title: 'No message is written or sent to this number' };

/**
 * Builds the Phones page's parts of the list. `list` is how they reach the list around them, as for createEmailList: `signal`,
 * `view()`, `showView(state)`, `params()`, `total()`, `rows()`, `redrawRow(row)`, `redrawRows()`, `reload()`, and `onChanged()`.
 *
 * Returns what the list places (`column`, `views`) and what it calls: `countRemoved(signal)` and `countInPlay()` as it reads its
 * rows, `update(removedTotal)` when it has them, `emptyRemoved(further)` for an empty Removed view, `setGoing(going)` and
 * `setResumeFailed(numbers)` when the panel reads its data.
 */
export function createPhoneList(list) {
  const { signal } = list;
  /** Messages are being written or sent, as the panel says: every change to a number waits for Stop. */
  let going = false;
  let removedTotal = 0;
  /** The numbers whose sent message went without the resume, as the panel's last reading says. */
  let withoutResume = new Set();
  /** The numbers whose Remove or Put back is on its way. */
  const busy = new Set();

  async function changed() {
    list.onChanged?.();
    await list.reload();
  }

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
    const now = list.rows().find((candidate) => candidate.value === row.value);
    if (now) list.redrawRow(now);
  }

  const setRemoved = (row, removed) =>
    changeRow(row, async () => {
      const result = await api.post('/api/whatsapp/remove', { numbers: [row.value], removed }, { signal });
      const refusal = result.refused[0];
      if (refusal) toast({ tone: 'warn', title: removed ? 'Not removed' : 'Not put back', message: `${refusal.number}: ${refusal.why}` });
      else toast.ok(removed ? `${row.value} is removed: no message is written or sent to it.` : `${row.value} is back in the messaging.`);
    });

  function rowButton(text, label, title, onClick, held) {
    return button({ text, small: true, label, title: going ? PRESS_STOP : title, disabled: going || held, onClick });
  }

  /** The state of a number in the messaging, as a chip, and what can be done with it. */
  function actionCell(row) {
    const state = row.state ?? null;
    const held = busy.has(row.value);
    let mark;
    if (state === 'sent' && withoutResume.has(row.value)) mark = SENT_WITHOUT_RESUME;
    else if (state !== null) mark = STATES[state];
    else mark = NO_MESSAGE[row.noMessage] ?? NO_MESSAGE_PLAIN;
    const parts = [mark ? chip(mark.label, { tone: mark.tone, title: mark.title }) : null];
    if (REMOVABLE.has(state)) {
      parts.push(rowButton('Remove', 'Remove ' + row.value, 'Take this number out of the messaging: no message is written or sent to it', () => setRemoved(row, true), held));
    } else if (state === 'removed') {
      parts.push(rowButton('Put back', 'Put back ' + row.value, 'Give this number back to the messaging', () => setRemoved(row, false), held));
    }
    return el('div', { class: 'contact__actions' }, parts);
  }

  const column = { key: 'action', label: 'Messaging', width: 200, csv: (row) => row.state ?? '', render: actionCell, skeleton: () => skeleton({ width: 72, height: 24 }) };

  /** Remove or Put back for the rows selected: in requests of at most 100, the server passing over the ones it will not take. */
  async function removeBatch(rows, removed) {
    const answers = [];
    const sent = await sendBatch({
      path: '/api/whatsapp/remove',
      parts: requestsOf(rows.map((row) => row.value), { removed }, 'numbers'),
      body: (part) => ({ removed, numbers: part }),
      signal,
      onAnswer: (answer) => answers.push(answer),
    });
    const changed = answers.reduce((sum, answer) => sum + (typeof answer.changed === 'number' ? answer.changed : 0), 0);
    return withFailure(sent, { changed, passedOver: answers.flatMap((answer) => answer.refused) });
  }

  const heldWhileGoing = () => (going ? PRESS_STOP : null);
  const batchActions = () => [
    { key: 'remove', label: 'Remove', title: 'Take these numbers out of the messaging: no message is written or sent to them', show: () => list.view().state === 'active', hold: heldWhileGoing, run: (rows) => removeBatch(rows, true) },
    { key: 'putBack', label: 'Put back', title: 'Give these numbers back to the messaging', show: () => list.view().state === 'removed', hold: heldWhileGoing, run: (rows) => removeBatch(rows, false) },
  ];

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

  function render() {
    const shown = list.view().state;
    for (const [key, control] of viewButtons) {
      control.setAttribute('aria-pressed', String(shown === key));
      if (key === 'removed') control.textContent = `Removed (${number(removedTotal)})`;
    }
  }

  render();

  return {
    column,
    views,
    batchActions,
    /** In play, the Removed view's count, read beside the list under the same search, site, and dates; null in the Removed view. */
    countRemoved(requestSignal) {
      if (list.view().state !== 'active') return null;
      return api.get('/api/contacts', { ...list.params(), state: 'removed', page: 1, pageSize: 1 }, { signal: requestSignal }).then((result) => result.total);
    },
    countInPlay: () => null,
    update(removed) {
      removedTotal = removed;
      render();
    },
    emptyRemoved(further) {
      return emptyState({ icon: 'phones', title: 'No number is removed', text: 'A number you remove shows here, and Put back gives it back to the messaging.' + further });
    },
    /** Messages are being written or sent (or no longer are): the buttons that change a number wait, and the list is read again when it ends. */
    setGoing(value) {
      if (value === going) return;
      const ended = going && !value;
      going = value;
      list.redrawRows();
      if (ended) void list.reload();
    },
    /** The numbers whose sent message went without the resume, so their chip says so; the rows are drawn again when that changed. */
    setResumeFailed(numbers) {
      const next = new Set(numbers);
      if (next.size === withoutResume.size && [...next].every((value) => withoutResume.has(value))) return;
      withoutResume = next;
      list.redrawRows();
    },
  };
}
