// The Phones page's panel: the AI writes one very short message to each phone number found in a job description, fitted to the job
// it came from and the owner's resume, the owner looks the messages over, sends one to their own number as a test, and sends them
// all from their own WhatsApp with the resume PDF (docs/superpowers/specs/2026-12-06-whatsapp-messages-design.md). Nothing is sent
// until Send is pressed and confirmed. It follows the Emails page's panel (email-outreach.js) and uses its classes.

import { api } from '../api.js';
import { chunk, sendInParts, withFailure } from '../components/batch-actions.js';
import { createBatchBar } from '../components/batch-bar.js';
import { button } from '../components/controls.js';
import { Selection } from '../components/selection.js';
import { toast } from '../components/toast.js';
import { el, fill, icon } from '../dom.js';
import { exactTime, number, plural, relativeTime } from '../format.js';
import { SENT_WITHOUT_RESUME, STATES } from './whatsapp-list.js';

const POLL_MS = 2000;

/** Why a message cannot be ticked in or out or removed, by status; a status not listed can be changed. */
const LOCKED = {
  sent: 'Already sent',
  unknown: 'It may have gone out, so it is never sent again',
  sending: 'Being sent now',
  not_on_whatsapp: 'WhatsApp does not know this number, so it is never messaged',
};

/** The statuses whose error line is shown. */
const SHOWS_ERROR = new Set(['failed', 'unknown']);

/** The statuses whose message can be sent to the owner as a test (WhatsAppOutreach.sendTest): written and not sent. */
const TESTABLE = new Set(['draft', 'failed', 'skipped']);

/** The statuses Remove takes a number out of the messaging from (WhatsAppOutreach.setRemoved). */
const REMOVABLE = new Set(['draft', 'failed', 'skipped']);

/** The controls of one message that keep the focus when the messages are drawn again. */
const FOCUS_PARTS = ['outreach__pick', 'outreach__toggle', 'outreach__subject', 'outreach__test-one', 'outreach__remove'];

const PRESS_STOP = 'Messages are being written or sent: wait for it to end, or press Stop';

/** The chip class of a state's tone, as the Emails page's panel names them. */
const TONE_CLASS = { info: ' outreach__chip--info', ok: ' outreach__chip--ok', danger: ' outreach__chip--danger', warn: ' outreach__chip--warning' };

const wordsOf = (text) => (text.trim() === '' ? 0 : text.trim().split(/\s+/).length);

/**
 * Mounts the panel into `root`. `onView(view)` is called with the panel's data each time it is read, so the list below knows whether
 * messages are being written or sent. `onChanged()` is called after the panel changed a number, so the list reads its rows again.
 * Returns `reload()`, for the list to call after it changed a number.
 */
export function mountWhatsAppOutreach(root, ctx, { onView, onChanged } = {}) {
  const { signal } = ctx;
  let data = null;
  let timer = 0;
  let acting = false;
  /** The numbers whose message the owner opened: the messages are drawn again on every read, and they stay open. */
  const opened = new Set();
  /** Each message's item and the number it is for, so a redraw finds the message that held the focus. */
  const numberOfItem = new WeakMap();

  const setup = el('ul', { class: 'outreach__setup' });
  const status = el('p', { class: 'outreach__status', 'aria-live': 'polite' });
  const writeButton = button({
    text: 'Write messages',
    variant: 'primary',
    small: true,
    onClick: () => void act('/api/whatsapp/write', {}, 'Writing has started.'),
  });
  const sendButton = button({ text: 'Send', iconName: 'send', small: true, onClick: sendAll });
  const stopButton = button({ text: 'Stop', small: true, onClick: () => act('/api/whatsapp/stop', {}, 'Stopping after the message in hand.') });
  const drafts = el('ul', { class: 'outreach__drafts' });
  // The messages ticked for the batch bar, by number.
  const picked = new Selection();
  const pickAll = el('input', { type: 'checkbox', class: 'outreach__pick', id: 'whatsapp-pick-all', on: { click: () => pickEveryMessage() } });
  const pickAllRow = el('div', { class: 'outreach__selectall', hidden: true }, [pickAll, el('label', { for: 'whatsapp-pick-all', text: 'Select all written messages' })]);

  root.replaceChildren(
    el('div', { class: 'outreach__card' }, [
      el('h2', { class: 'outreach__title' }, [el('span', { class: 'card__icon', 'aria-hidden': 'true', dataset: { hue: 'green' } }, icon('phones')), el('span', { text: 'Message these numbers' })]),
      el('p', {
        class: 'page-note',
        text: 'A message goes from your own WhatsApp to a person who does not have your number. The AI writes one very short message to each number found in a job description, about that job, and the tool sends it only when you press Send: once per number, with long pauses between messages and a daily limit. WhatsApp can still restrict an account that people report.',
      }),
      setup,
      el('div', { class: 'toolbar outreach__actions' }, [writeButton, sendButton, stopButton]),
      status,
      pickAllRow,
      drafts,
    ]),
  );

  /** A setup line: `ok` true is a tick, false a warning, null a question mark (not known yet). */
  function setupItem(ok, text) {
    return el('li', { class: ok === false || ok === null ? 'outreach__todo' : 'outreach__ok' }, [
      el('span', { class: 'outreach__mark', 'aria-hidden': 'true', text: ok === true ? '✓' : ok === null ? '?' : '!' }),
      el('span', { text }),
    ]);
  }

  function statusLine(s) {
    if (s.state === 'writing' && s.settingUpAi) return s.done > 0 ? `Getting the AI ready: ${number(s.done)} of ${number(s.total)} written.` : 'Getting the AI ready.';
    if (s.state === 'writing') return s.total > 0 ? `Writing: ${number(s.done)} of ${number(s.total)} written.` : 'Writing messages.';
    if (s.state === 'sending') {
      const next = s.nextAt ? Math.max(0, Math.round((Date.parse(s.nextAt) - Date.now()) / 1000)) : null;
      return `Sending: ${number(s.done)} of ${number(s.total)} sent${next !== null ? `, the next in ${next} s` : ''}.`;
    }
    return s.message ? s.message.charAt(0).toUpperCase() + s.message.slice(1) + '.' : '';
  }

  /** Whether the setup lets a send go: the resume PDF is needed only when it is attached. */
  const resumeReady = () => !data.setup.attachResume || data.setup.resume.ok;

  /**
   * Why no test can be sent now, or null: each message's Send me this one is held for the same reasons and says so in the same
   * words.
   */
  function testHeld() {
    const { setup: s, status: job } = data;
    if (job.state !== 'idle') return PRESS_STOP;
    if (s.attachResume && !s.resume.ok) return `No resume PDF to attach: ${s.resume.problem}`;
    return null;
  }

  /** Sends one written message and the resume to the owner's own number; the number is never shown. */
  async function sendTest(target) {
    const result = await act('/api/whatsapp/test', { number: target });
    if (result?.sentTo) toast.ok(`A test went to ${result.sentTo}. Check your WhatsApp.`);
  }

  function draftItem(d) {
    const meta = d.status === 'sent' && d.resume === 'failed' ? SENT_WITHOUT_RESUME : (STATES[d.status] ?? { label: d.status, tone: 'neutral' });
    const locked = LOCKED[d.status];
    const going = data?.status.state !== 'idle';
    const job = [d.title, d.company ? 'at ' + d.company : ''].filter(Boolean).join(' ');
    const when = d.sentAt ? 'Sent ' + relativeTime(d.sentAt) : d.writtenAt ? 'Written ' + relativeTime(d.writtenAt) : '';
    const words = wordsOf(d.text);
    const characters = Array.from(d.text).length;
    const held = testHeld();
    const sendingNow = data?.status.state === 'sending';
    const toggle =
      locked === undefined
        ? button({
            text: d.status === 'skipped' ? 'Send it' : 'Don’t send',
            small: true,
            label: (d.status === 'skipped' ? 'Send the message to ' : 'Do not send the message to ') + d.number,
            title: sendingNow ? 'Press Stop to change which messages go' : d.status === 'skipped' ? 'Put this message back among the ones Send sends' : 'Leave this message out when you press Send',
            disabled: sendingNow || acting,
            onClick: () => act('/api/whatsapp/draft', { number: d.number, send: d.status === 'skipped' }),
            className: 'outreach__toggle',
          })
        : null;
    const remove = REMOVABLE.has(d.status)
      ? button({
          text: 'Remove',
          small: true,
          label: 'Remove ' + d.number,
          title: going ? PRESS_STOP : 'Take this number out of the messaging: no message is written or sent to it',
          disabled: going || acting,
          onClick: () => removeNumber(d.number),
          className: 'outreach__remove',
        })
      : null;
    const testThis = TESTABLE.has(d.status)
      ? button({
          text: 'Send me this one',
          small: true,
          label: 'Send me this one: the message to ' + d.number,
          title: held ?? 'Send this message and your resume to your own WhatsApp number, to see what a recruiter gets',
          disabled: held !== null || acting,
          onClick: () => sendTest(d.number),
          className: 'outreach__test-one',
        })
      : null;
    const detail = d.status === 'sent' && d.resume === 'failed' ? d.resumeError : SHOWS_ERROR.has(d.status) ? d.error : null;
    const message = el('details', { class: 'outreach__email', open: opened.has(d.number) }, [
      el('summary', { class: 'outreach__subject', text: `Message: ${plural(words, 'word', 'words')}, ${plural(characters, 'character', 'characters')}` }),
      el('pre', { class: 'outreach__body', text: d.text }),
      detail ? el('p', { class: 'outreach__error', text: detail }) : null,
      toggle || remove || testThis ? el('div', { class: 'outreach__test' }, [toggle, remove, testThis]) : null,
    ]);
    message.addEventListener('toggle', () => {
      if (message.open) opened.add(d.number);
      else opened.delete(d.number);
    });
    const pick = el('input', {
      type: 'checkbox',
      class: 'outreach__pick',
      'aria-label': 'Select the message to ' + d.number,
      title: 'Select this message for Send it, Don’t send, or Remove below',
      checked: picked.has(d.number),
      on: { click: (event) => pickMessage(d, event) },
    });
    const item = el('li', { class: 'outreach__draft', 'data-selected': picked.has(d.number) ? 'true' : undefined }, [
      el('div', { class: 'outreach__row' }, [
        pick,
        el('span', { class: 'outreach__address', title: d.number, text: d.number }),
        el('span', { class: `outreach__chip${TONE_CLASS[meta.tone] ?? ''}`, title: meta.title, text: meta.label }),
        job ? el('span', { class: 'outreach__job muted', title: job, text: job }) : null,
        when ? el('span', { class: 'outreach__when muted', title: exactTime(d.sentAt ?? d.writtenAt), text: when }) : null,
      ]),
      message,
    ]);
    numberOfItem.set(item, d.number);
    return item;
  }

  // ---------------------------------------------------------------- selecting messages for the batch bar

  /** A click on a message's box: Shift extends from the message last ticked to this one. */
  function pickMessage(d, event) {
    const on = event.target.checked;
    const order = data.drafts.map((entry) => entry.number);
    const from = picked.anchor === null ? -1 : order.indexOf(picked.anchor);
    const to = order.indexOf(d.number);
    if (event.shiftKey && from !== -1) {
      const [low, high] = from < to ? [from, to] : [to, from];
      picked.toggleMany(data.drafts.slice(low, high + 1).map((entry) => [entry.number, entry]), on);
    } else {
      picked.toggleMany([[d.number, d]], on);
    }
    picked.anchor = d.number;
  }

  function pickEveryMessage() {
    const every = data.drafts.length > 0 && data.drafts.every((d) => picked.has(d.number));
    picked.toggleMany(data.drafts.map((d) => [d.number, d]), !every);
  }

  function paintPicked() {
    for (const item of drafts.children) {
      const target = numberOfItem.get(item);
      const on = target !== undefined && picked.has(target);
      if (on) item.setAttribute('data-selected', 'true');
      else item.removeAttribute('data-selected');
      const box = item.querySelector('.outreach__pick');
      if (box) box.checked = on;
    }
    const all = data !== null && data.drafts.length > 0 && data.drafts.every((d) => picked.has(d.number));
    pickAll.checked = all;
    pickAll.indeterminate = !all && picked.size > 0;
  }
  picked.subscribe(paintPicked);

  /** Sends the picked numbers to `path` in parts of 100, `extra` beside them; the answer's `changed` is added up. */
  async function batchSend(path, rows, extra) {
    const answers = [];
    const sent = await sendInParts({
      path,
      parts: chunk(rows.map((row) => row.number), 100),
      body: (part) => ({ ...extra, numbers: part }),
      signal,
      onAnswer: (answer) => answers.push(answer),
    });
    const changed = answers.reduce((sum, answer) => sum + (typeof answer.changed === 'number' ? answer.changed : 0), 0);
    return withFailure(sent, { changed, passedOver: answers.flatMap((answer) => answer.refused ?? []) });
  }

  const heldWhileGoing = () => (data?.status.state !== 'idle' ? PRESS_STOP : null);
  createBatchBar({
    selection: picked,
    signal,
    host: ctx.shell.main,
    noun: 'message',
    nouns: 'messages',
    label: 'Batch actions for the selected messages',
    pageKeys: () => data?.drafts.map((d) => d.number) ?? [],
    getKey: (d) => d.number,
    onDone: async () => {
      await load();
      onChanged?.();
    },
    actions: [
      { key: 'send', label: 'Send it', title: 'Put these messages among the ones Send sends', hold: heldWhileGoing, run: (rows) => batchSend('/api/whatsapp/draft', rows, { send: true }) },
      { key: 'skip', label: 'Don’t send', title: 'Leave these messages out when you press Send', hold: heldWhileGoing, run: (rows) => batchSend('/api/whatsapp/draft', rows, { send: false }) },
      { key: 'remove', label: 'Remove', title: 'Take these numbers out of the messaging: no message is written or sent to them. Put back, on the list below, gives them back', hold: heldWhileGoing, run: (rows) => batchSend('/api/whatsapp/remove', rows, { removed: true }) },
    ],
  });

  /**
   * Draws the written messages again: a message opened stays open, and the control that had the focus has it again, or that
   * message's summary while the control waits.
   */
  function renderDrafts() {
    const active = document.activeElement;
    const from = active instanceof HTMLElement && drafts.contains(active) ? active.closest('.outreach__draft') : null;
    const part = from ? FOCUS_PARTS.find((name) => active.classList.contains(name)) : undefined;
    const target = from ? numberOfItem.get(from) : undefined;
    const items = data.drafts.map(draftItem);
    drafts.replaceChildren(...items);
    paintPicked();
    if (part === undefined) return;
    const item = items.find((node) => numberOfItem.get(node) === target);
    const control = item?.querySelector('.' + part);
    (control && !control.disabled ? control : item?.querySelector('.outreach__subject'))?.focus({ preventScroll: true });
  }

  function render() {
    if (!data) return;
    const { setup: s, counts, status: job } = data;
    const sendable = counts.draft + counts.failed;
    const removed = counts.removed > 0 ? `, ${number(counts.removed)} removed` : '';
    let linkedLine;
    if (s.linked === true) linkedLine = setupItem(true, 'WhatsApp: linked.');
    else if (s.linked === false) linkedLine = setupItem(false, 'WhatsApp: not linked. Run npm run check-login:whatsapp and scan the code with your phone, then press Send again.');
    else linkedLine = setupItem(null, 'WhatsApp: not checked yet in this session. Run npm run check-login:whatsapp once to link it; Send checks it again.');
    fill(setup, [
      linkedLine,
      !s.attachResume
        ? setupItem(true, 'Resume: not attached (WHATSAPP_ATTACH_RESUME is off in .env), so only the text goes.')
        : setupItem(s.resume.ok, s.resume.ok ? `Resume: ${s.resume.filename} goes with every message.` : `Resume: ${s.resume.problem}.`),
      setupItem(s.sentToday < s.maxPerDay, `Today: ${number(s.sentToday)} of ${number(s.maxPerDay)} sent.`),
      // Only when the server says so: a switch is a thing to be aware of, so it is a warning mark when runs send by themselves.
      typeof s.sendFromRuns === 'boolean'
        ? setupItem(
            !s.sendFromRuns,
            s.sendFromRuns
              ? 'Runs send by themselves: each run messages the numbers it found when it ends, within the same daily limit (WHATSAPP_SEND_FROM_RUNS=true).'
              : 'Runs do not send: numbers wait here until you press Send (WHATSAPP_SEND_FROM_RUNS=false).',
          )
        : null,
      setupItem(
        counts.waiting === 0,
        counts.waiting === 0 ? `Every number has a message written${removed}.` : `${plural(counts.waiting, 'number has', 'numbers have')} no message written yet${removed}.`,
      ),
    ]);
    const going = job.state !== 'idle';
    writeButton.disabled = going || acting || counts.waiting === 0;
    sendButton.disabled = going || acting || !resumeReady() || sendable === 0;
    sendButton.lastElementChild?.replaceChildren(sendable > 0 ? `Send ${number(sendable)}` : 'Send');
    stopButton.hidden = !going;
    status.textContent = statusLine(job);
    status.classList.toggle('outreach__error', !going && Boolean(job.error));
    // A message that is no longer written (removed) is no longer picked; the others are as just read.
    picked.retain(new Set(data.drafts.map((d) => d.number)));
    for (const d of data.drafts) picked.refresh(d.number, d);
    pickAllRow.hidden = data.drafts.length === 0;
    renderDrafts();
    if (going) schedule();
  }

  function schedule() {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void load(), POLL_MS);
  }

  async function load() {
    if (signal.aborted) return;
    try {
      data = await api.get('/api/whatsapp/outreach', undefined, { signal });
      render();
      onView?.(data);
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = 'Could not read the messages: ' + error.message;
    }
  }

  /** Posts to `path`; a refusal is a toast with the server's own words. Reads the panel again after, and the list when `changes`. */
  async function act(path, body, done, changes = path.endsWith('/draft')) {
    acting = true;
    render();
    try {
      const result = await api.post(path, body ?? {}, { signal });
      if (done) toast.info(done);
      return result;
    } catch (error) {
      if (!signal.aborted) toast({ tone: 'danger', title: 'That did not work', message: error.message });
      return null;
    } finally {
      acting = false;
      await load();
      if (changes && !signal.aborted) onChanged?.();
    }
  }

  async function removeNumber(target) {
    const result = await act('/api/whatsapp/remove', { numbers: [target], removed: true }, undefined, true);
    if (result === null) return;
    const refusal = result.refused?.[0];
    if (refusal) toast({ tone: 'warn', title: 'Not removed', message: `${refusal.number}: ${refusal.why}` });
    else toast.ok(`${target} is removed: no message is written or sent to it.`);
  }

  async function sendAll() {
    if (!data) return;
    const n = data.counts.draft + data.counts.failed;
    const { attachResume, maxPerDay, sentToday } = data.setup;
    const ok = window.confirm(
      `Send ${plural(n, 'message', 'messages')} from your own WhatsApp${attachResume ? ', each with your resume attached' : ''}?\n\nA long pause stands between two, and at most ${maxPerDay} go today (${sentToday} already sent). Press Stop to end it. WhatsApp opens in its own window; if it is not linked, scan its code there.`,
    );
    if (ok) await act('/api/whatsapp/send', {}, 'Sending has started.');
  }

  signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
  ctx.onDataChanged(() => {
    if (!data || data.status.state === 'idle') void load();
  });
  void load();

  return {
    reload: () => load(),
    unmount() {
      window.clearTimeout(timer);
    },
  };
}
