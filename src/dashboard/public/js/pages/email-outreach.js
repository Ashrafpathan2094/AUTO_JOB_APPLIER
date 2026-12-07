// The Emails page's panel: the AI writes one email to each address found in a job description, fitted to the job it came from
// and the owner's resume, and the owner's template writes one to each address added by hand, and to the found ones when no AI
// provider answers; the owner looks them over, sends a test to themselves, and sends them all from their Gmail with the resume
// PDF attached (docs/superpowers/specs/2026-11-08-jd-emails-design.md). Nothing is sent until Send all is pressed and
// confirmed. Its Template part, where the owner writes the template, is email-template.js.

import { api } from '../api.js';
import { chunk, sendInParts, withFailure } from '../components/batch-actions.js';
import { createBatchBar } from '../components/batch-bar.js';
import { button } from '../components/controls.js';
import { Selection } from '../components/selection.js';
import { toast } from '../components/toast.js';
import { el, fill, icon } from '../dom.js';
import { exactTime, number, plural, relativeTime } from '../format.js';
import { mountTemplate } from './email-template.js';

const POLL_MS = 2000;

const STATUS = {
  draft: { label: 'Ready', tone: 'info' },
  skipped: { label: 'Left out', tone: 'muted' },
  sending: { label: 'Sending', tone: 'info' },
  sent: { label: 'Sent', tone: 'ok' },
  failed: { label: 'Refused for now', tone: 'warning' },
  rejected: { label: 'Address refused', tone: 'danger' },
  unknown: { label: 'Unknown', tone: 'warning' },
};

/** Why a tick cannot be changed, by status; a status not listed can be ticked in or out. */
const LOCKED = {
  sent: 'Already sent',
  unknown: 'It may have gone out, so it is never sent again',
  sending: 'Being sent now',
  rejected: 'Gmail refused this address for good, so it is never sent',
};

/**
 * The statuses whose error line is shown. A removed email put back is a draft again and keeps the error of an earlier send,
 * which says nothing about it now.
 */
const SHOWS_ERROR = new Set(['failed', 'rejected', 'unknown']);

/** The statuses whose email can be sent to the owner as a test (EmailOutreach.sendTest): written and never sent. */
const TESTABLE = new Set(['draft', 'failed', 'skipped']);

/**
 * The controls of one email that keep the focus when the emails are drawn again: its tick, its subject, its Send me this one,
 * its Forget this email.
 */
const FOCUS_PARTS = ['outreach__pick', 'outreach__tick', 'outreach__subject', 'outreach__test-one', 'outreach__forget'];

/** Why Forget this email waits: the server refuses every change to the emails while a job is going. */
const FORGET_HELD = 'Emails are being written or sent: wait for it to end, or press Stop';

/**
 * Mounts the panel into `root`. `onView(view)` is called with the panel's data each time it is read, so the list below knows
 * whether emails are being written or sent, and `onChanged()` after a batch changed addresses' emails, so the list reads its rows again. Returns `reload()`, for the list to call after it changed an address.
 */
export function mountOutreach(root, ctx, { onView, onChanged } = {}) {
  const { signal } = ctx;
  let data = null;
  let timer = 0;
  let acting = false;
  /**
   * Write emails was pressed here, or seen going: once it ends, the Template part reads the template again. A press is noted
   * as well as a job seen going, since one with nothing for the AI can end before the panel reads again.
   */
  let writing = false;
  /** The addresses whose email the owner opened: the list of emails is drawn again on every read, and they stay open. */
  const opened = new Set();
  /** Each email's item and the address it is for, so a redraw finds the email that held the focus. */
  const addressOfItem = new WeakMap();

  const setup = el('ul', { class: 'outreach__setup' });
  const status = el('p', { class: 'outreach__status', 'aria-live': 'polite' });
  const writeButton = button({
    text: 'Write emails',
    variant: 'primary',
    small: true,
    onClick: () => {
      writing = true;
      void act('/api/emails/write', {}, 'Writing has started.');
    },
  });
  const testButton = button({ text: 'Send me a test', small: true, onClick: () => sendTest() });
  const sendButton = button({ text: 'Send all', iconName: 'emails', small: true, onClick: sendAll });
  const stopButton = button({ text: 'Stop', small: true, onClick: () => act('/api/emails/stop', {}, 'Stopping after the email in hand.') });
  const drafts = el('ul', { class: 'outreach__drafts' });
  // The emails ticked for the batch bar, by address (not the tick that says an email goes: that is each email's own Send tick).
  const picked = new Selection();
  const pickAll = el('input', { type: 'checkbox', class: 'outreach__pick', id: 'email-pick-all', on: { click: () => pickEveryEmail() } });
  const pickAllRow = el('div', { class: 'outreach__selectall', hidden: true }, [pickAll, el('label', { for: 'email-pick-all', text: 'Select all written emails' })]);
  // The Template part reads the template itself; after a Save the panel reads its Template line again.
  const templatePart = el('section', { class: 'template' });
  const template = mountTemplate(templatePart, ctx, { onSaved: () => void load() });

  root.replaceChildren(
    el('div', { class: 'outreach__card' }, [
      el('h2', { class: 'outreach__title' }, [el('span', { class: 'card__icon', 'aria-hidden': 'true', dataset: { hue: 'rose' } }, icon('send')), el('span', { text: 'Email these addresses' })]),
      el('p', {
        class: 'page-note',
        text: 'The AI writes one email to each address found in a job description, about that job, from its description and your resume. Your template writes the email to each address you add by hand, with no AI, and to the found ones when the AI cannot be used or no AI provider answers. Every email goes from your Gmail with your resume PDF attached, and only when you press Send all. Each address is emailed once, ever.',
      }),
      setup,
      templatePart,
      el('div', { class: 'toolbar outreach__actions' }, [writeButton, testButton, sendButton, stopButton]),
      status,
      pickAllRow,
      drafts,
    ]),
  );

  function setupItem(ok, text) {
    return el('li', { class: ok ? 'outreach__ok' : 'outreach__todo' }, [el('span', { class: 'outreach__mark', 'aria-hidden': 'true', text: ok ? '✓' : '!' }), el('span', { text })]);
  }

  function statusLine(s) {
    // The AI is named only while it is being set up: the template's emails need none.
    if (s.state === 'writing' && s.settingUpAi) return s.done > 0 ? `Getting the AI ready: ${number(s.done)} of ${number(s.total)} written.` : 'Getting the AI ready.';
    if (s.state === 'writing') return s.total > 0 ? `Writing: ${number(s.done)} of ${number(s.total)} written.` : 'Writing emails.';
    if (s.state === 'sending') {
      const next = s.nextAt ? Math.max(0, Math.round((Date.parse(s.nextAt) - Date.now()) / 1000)) : null;
      return `Sending: ${number(s.done)} of ${number(s.total)} sent${next !== null ? `, the next in ${next} s` : ''}.`;
    }
    return s.message ? s.message.charAt(0).toUpperCase() + s.message.slice(1) + '.' : '';
  }

  /**
   * Why no test can be sent now, for the setup or a job going, or null: Send me a test and each email's Send me this one are
   * held for the same reasons and say so in the same words.
   */
  function testHeld() {
    const { setup: s, status: job } = data;
    if (job.state !== 'idle') return 'Emails are being written or sent: wait for it to end, or press Stop';
    if (!s.gmail) return 'Gmail is not set: add GMAIL_ADDRESS and GMAIL_APP_PASSWORD to .env';
    if (!s.resume.ok) return `No resume PDF to attach: ${s.resume.problem}`;
    return null;
  }

  /** Sends one written email (the first, or `address`'s) to the owner's own Gmail, marked as a test. */
  async function sendTest(address) {
    const result = await act('/api/emails/test', address === undefined ? {} : { address });
    if (result?.sentTo) toast.ok(`A test went to ${result.sentTo}. Check your inbox.`);
  }

  /**
   * Forget this email: the email the template wrote for a found address, in place of the AI, is cleared, so the address waits
   * and the next Write emails hands it to the AI. The panel reads again after it (act).
   */
  async function forget(address) {
    const result = await act('/api/emails/forget', { addresses: [address] });
    if (result === null) return;
    const refusal = result.refused?.[0];
    if (refusal) toast({ tone: 'warn', title: 'Not forgotten', message: `${refusal.address}: ${refusal.why}` });
    else toast.ok('Forgotten: the AI writes it next time you press Write emails.');
  }

  function draftItem(d) {
    const meta = STATUS[d.status] ?? { label: d.status, tone: 'muted' };
    const locked = LOCKED[d.status];
    const sending = data?.status.state === 'sending';
    const tick = el('input', {
      type: 'checkbox',
      class: 'outreach__tick',
      'aria-label': 'Send to ' + d.address,
      title: locked ?? (sending ? 'Press Stop to change which emails go' : 'Send this email'),
    });
    tick.checked = d.status === 'draft' || d.status === 'failed' || (locked !== undefined && d.status !== 'rejected');
    tick.disabled = locked !== undefined || sending;
    tick.addEventListener('change', () => act('/api/emails/draft', { address: d.address, send: tick.checked }));
    const job = [d.title, d.company ? 'at ' + d.company : ''].filter(Boolean).join(' ');
    const when = d.sentAt ? 'Sent ' + relativeTime(d.sentAt) : d.writtenAt ? 'Written ' + relativeTime(d.writtenAt) : '';
    // Send me a test sends the first written email; this one sends the email it is under, a template one among them. Beside it,
    // an email the template wrote for a found address, in place of the AI, can be forgotten (the server says which: forgettable).
    const held = testHeld();
    const going = data?.status.state !== 'idle';
    const testThis = TESTABLE.has(d.status)
      ? el('div', { class: 'outreach__test' }, [
          button({
            text: 'Send me this one',
            small: true,
            label: 'Send me this one: the email to ' + d.address,
            title: held ?? 'Send this email to your own Gmail, marked [Test], with your resume attached',
            disabled: held !== null || acting,
            onClick: () => sendTest(d.address),
            className: 'outreach__test-one',
          }),
          d.forgettable === true
            ? button({
                text: 'Forget this email',
                small: true,
                label: 'Forget this email: the email to ' + d.address,
                title: going ? FORGET_HELD : 'Clear this email, which your template wrote in place of the AI, so the AI writes one next time you press Write emails',
                disabled: going || acting,
                onClick: () => forget(d.address),
                className: 'outreach__forget',
              })
            : null,
        ])
      : null;
    const email = el('details', { class: 'outreach__email', open: opened.has(d.address) }, [
      el('summary', { class: 'outreach__subject', text: d.subject }),
      el('pre', { class: 'outreach__body', text: d.body }),
      d.error && SHOWS_ERROR.has(d.status) ? el('p', { class: 'outreach__error', text: d.error }) : null,
      testThis,
    ]);
    email.addEventListener('toggle', () => {
      if (email.open) opened.add(d.address);
      else opened.delete(d.address);
    });
    const pick = el('input', {
      type: 'checkbox',
      class: 'outreach__pick',
      'aria-label': 'Select the email to ' + d.address,
      title: 'Select this email for Send it, Don’t send, or Forget below',
      checked: picked.has(d.address),
      on: { click: (event) => pickEmail(d, event) },
    });
    const item = el('li', { class: 'outreach__draft', 'data-selected': picked.has(d.address) ? 'true' : undefined }, [
      el('div', { class: 'outreach__row' }, [
        pick,
        tick,
        el('span', { class: 'outreach__address', title: d.address, text: d.address }),
        el('span', { class: `outreach__chip outreach__chip--${meta.tone}`, text: meta.label }),
        d.fromTemplate ? el('span', { class: 'outreach__chip', title: 'Written from your template, with no AI', text: 'From your template' }) : null,
        job ? el('span', { class: 'outreach__job muted', title: job, text: job }) : null,
        when ? el('span', { class: 'outreach__when muted', title: exactTime(d.sentAt ?? d.writtenAt), text: when }) : null,
      ]),
      email,
    ]);
    addressOfItem.set(item, d.address);
    return item;
  }

  // ---------------------------------------------------------------- selecting emails for the batch bar

  /** A click on an email's box: Shift extends from the email last ticked to this one. */
  function pickEmail(d, event) {
    const on = event.target.checked;
    const order = data.drafts.map((entry) => entry.address);
    const from = picked.anchor === null ? -1 : order.indexOf(picked.anchor);
    const to = order.indexOf(d.address);
    if (event.shiftKey && from !== -1) {
      const [low, high] = from < to ? [from, to] : [to, from];
      picked.toggleMany(data.drafts.slice(low, high + 1).map((entry) => [entry.address, entry]), on);
    } else {
      picked.toggleMany([[d.address, d]], on);
    }
    picked.anchor = d.address;
  }

  function pickEveryEmail() {
    const every = data.drafts.length > 0 && data.drafts.every((d) => picked.has(d.address));
    picked.toggleMany(data.drafts.map((d) => [d.address, d]), !every);
  }

  function paintPicked() {
    for (const item of drafts.children) {
      const address = addressOfItem.get(item);
      const on = address !== undefined && picked.has(address);
      if (on) item.setAttribute('data-selected', 'true');
      else item.removeAttribute('data-selected');
      const box = item.querySelector('.outreach__pick');
      if (box) box.checked = on;
    }
    const all = data !== null && data.drafts.length > 0 && data.drafts.every((d) => picked.has(d.address));
    pickAll.checked = all;
    pickAll.indeterminate = !all && picked.size > 0;
  }
  picked.subscribe(paintPicked);

  /** Sends the picked addresses to `path` in parts of 100; `key` names the answer's count of what was changed. */
  async function batchSend(path, rows, extra, key) {
    const answers = [];
    const sent = await sendInParts({
      path,
      parts: chunk(rows.map((row) => row.address), 100),
      body: (part) => ({ ...extra, addresses: part }),
      signal,
      onAnswer: (answer) => answers.push(answer),
    });
    const changed = answers.reduce((sum, answer) => sum + (typeof answer[key] === 'number' ? answer[key] : 0), 0);
    return withFailure(sent, { changed, passedOver: answers.flatMap((answer) => answer.refused ?? []) });
  }

  const heldWhileGoing = () => (data?.status.state !== 'idle' ? 'Emails are being written or sent: wait for it to end, or press Stop' : null);
  createBatchBar({
    selection: picked,
    signal,
    host: ctx.shell.main,
    noun: 'email',
    nouns: 'emails',
    label: 'Batch actions for the selected emails',
    pageKeys: () => data?.drafts.map((d) => d.address) ?? [],
    getKey: (d) => d.address,
    onDone: async () => {
      await load();
      onChanged?.();
    },
    actions: [
      { key: 'send', label: 'Send it', title: 'Put these emails among the ones Send all sends', hold: heldWhileGoing, run: (rows) => batchSend('/api/emails/draft', rows, { send: true }, 'changed') },
      { key: 'skip', label: 'Don’t send', title: 'Leave these emails out when you press Send all', hold: heldWhileGoing, run: (rows) => batchSend('/api/emails/draft', rows, { send: false }, 'changed') },
      {
        key: 'forget',
        label: 'Forget',
        title: 'Clear the emails your template wrote in place of the AI, so the AI writes them next time',
        undoable: false,
        hold: heldWhileGoing,
        confirm: (rows) => 'Forget ' + plural(rows.length, 'email', 'emails') + '? An email your template wrote for an address found in a job description is cleared, and the next Write emails hands it to the AI; any other is passed over.',
        run: (rows) => batchSend('/api/emails/forget', rows, {}, 'forgotten'),
      },
    ],
  });

  /**
   * Draws the written emails again: an email opened stays open, and the control that had the focus (an email's tick, subject,
   * or Send me this one) has it again, or that email's subject while the control waits (Send me this one, while it goes).
   */
  function renderDrafts() {
    const active = document.activeElement;
    const from = active instanceof HTMLElement && drafts.contains(active) ? active.closest('.outreach__draft') : null;
    const part = from ? FOCUS_PARTS.find((name) => active.classList.contains(name)) : undefined;
    const address = from ? addressOfItem.get(from) : undefined;
    const items = data.drafts.map(draftItem);
    drafts.replaceChildren(...items);
    paintPicked();
    if (part === undefined) return;
    const item = items.find((node) => addressOfItem.get(node) === address);
    const control = item?.querySelector('.' + part);
    const target = control && !control.disabled ? control : item?.querySelector('.outreach__subject');
    target?.focus({ preventScroll: true });
  }

  function render() {
    if (!data) return;
    const { setup: s, counts, status: job } = data;
    const sendable = counts.draft + counts.failed;
    const ready = s.gmail && s.resume.ok;
    const removed = counts.removed > 0 ? `, ${number(counts.removed)} removed` : '';
    fill(setup, [
      setupItem(s.gmail, s.gmail ? `Gmail: sending from ${s.address}.` : 'Gmail: not set. Add GMAIL_ADDRESS and GMAIL_APP_PASSWORD to .env (see the README), then reload this page.'),
      setupItem(s.resume.ok, s.resume.ok ? `Resume: ${s.resume.filename} goes with every email.` : `Resume: ${s.resume.problem}.`),
      // Always shown, since the template may write to the found addresses too; what is wrong with it is in the Template part.
      setupItem(
        s.template.ok,
        `Template: ${s.template.path} writes the emails to the addresses you add by hand, and to the addresses found in job descriptions when the AI cannot be used or no AI provider answers.`,
      ),
      setupItem(s.sentToday < s.maxPerDay, `Today: ${number(s.sentToday)} of ${number(s.maxPerDay)} sent.`),
      setupItem(
        counts.waiting === 0,
        counts.waiting === 0 ? `Every address has an email written${removed}.` : `${plural(counts.waiting, 'address has', 'addresses have')} no email written yet${removed}.`,
      ),
    ]);
    const going = job.state !== 'idle';
    writeButton.disabled = going || acting || counts.waiting === 0;
    const held = testHeld();
    const written = counts.draft + counts.failed + counts.skipped > 0;
    testButton.disabled = going || acting || !ready || !written;
    testButton.title = held ?? (written ? 'Send the first written email to your own Gmail, marked [Test], with your resume attached' : 'No email is written yet: press Write emails first');
    sendButton.disabled = going || acting || !ready || sendable === 0;
    sendButton.lastElementChild?.replaceChildren(sendable > 0 ? `Send all ${number(sendable)}` : 'Send all');
    stopButton.hidden = !going;
    status.textContent = statusLine(job);
    // An email that is no longer written (forgotten, or its address deleted) is no longer picked; the others are as just read.
    picked.retain(new Set(data.drafts.map((d) => d.address)));
    for (const d of data.drafts) picked.refresh(d.address, d);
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
      data = await api.get('/api/emails/outreach', undefined, { signal });
      if (data.status.state === 'writing') writing = true;
      render();
      onView?.(data);
      // A Write emails that ended read the template when it was pressed: the Template part reads it again, so it says what the
      // file holds now, as the Template line does.
      if (writing && data.status.state !== 'writing') {
        writing = false;
        void template.reload();
      }
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = 'Could not read the emails: ' + error.message;
    }
  }

  async function act(path, body, done) {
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
    }
  }

  async function sendAll() {
    if (!data) return;
    const n = data.counts.draft + data.counts.failed;
    const ok = window.confirm(
      `Send ${plural(n, 'email', 'emails')} from ${data.setup.address}, each with your resume attached?\n\nOne goes every minute or two, and at most ${data.setup.maxPerDay} today. Press Stop to end it.`,
    );
    if (ok) await act('/api/emails/send', {}, 'Sending has started.');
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
