// The Emails page's panel: the AI writes one email to each address, fitted to the job it came from and the owner's resume; the
// owner looks them over, sends a test to themselves, and sends them all from their Gmail with the resume PDF attached
// (docs/superpowers/specs/2026-11-08-jd-emails-design.md). Nothing is sent until Send all is pressed and confirmed.

import { api } from '../api.js';
import { button } from '../components/controls.js';
import { toast } from '../components/toast.js';
import { el } from '../dom.js';
import { exactTime, number, plural, relativeTime } from '../format.js';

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

/** Mounts the panel into `root`. */
export function mountOutreach(root, ctx) {
  const { signal } = ctx;
  let data = null;
  let timer = 0;
  let acting = false;

  const setup = el('ul', { class: 'outreach__setup' });
  const status = el('p', { class: 'outreach__status', 'aria-live': 'polite' });
  const writeButton = button({ text: 'Write emails', variant: 'primary', small: true, onClick: () => act('/api/emails/write', {}, 'Writing has started.') });
  const testButton = button({ text: 'Send me a test', small: true, onClick: sendTest });
  const sendButton = button({ text: 'Send all', iconName: 'emails', small: true, onClick: sendAll });
  const stopButton = button({ text: 'Stop', small: true, onClick: () => act('/api/emails/stop', {}, 'Stopping after the email in hand.') });
  const drafts = el('ul', { class: 'outreach__drafts' });

  root.replaceChildren(
    el('div', { class: 'outreach__card' }, [
      el('h2', { class: 'outreach__title', text: 'Email these addresses' }),
      el('p', {
        class: 'page-note',
        text: 'The AI writes one email to each address, about the job it was found in, from the job description and your resume. Every email goes from your Gmail with your resume PDF attached, and only when you press Send all. Each address is emailed once, ever.',
      }),
      setup,
      el('div', { class: 'toolbar outreach__actions' }, [writeButton, testButton, sendButton, stopButton]),
      status,
      drafts,
    ]),
  );

  function setupItem(ok, text) {
    return el('li', { class: ok ? 'outreach__ok' : 'outreach__todo' }, [el('span', { class: 'outreach__mark', 'aria-hidden': 'true', text: ok ? '✓' : '!' }), el('span', { text })]);
  }

  function statusLine(s) {
    if (s.state === 'writing') return s.total > 0 ? `Writing: ${number(s.done)} of ${number(s.total)} written.` : 'Getting the AI ready.';
    if (s.state === 'sending') {
      const next = s.nextAt ? Math.max(0, Math.round((Date.parse(s.nextAt) - Date.now()) / 1000)) : null;
      return `Sending: ${number(s.done)} of ${number(s.total)} sent${next !== null ? `, the next in ${next} s` : ''}.`;
    }
    return s.message ? s.message.charAt(0).toUpperCase() + s.message.slice(1) + '.' : '';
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
    return el('li', { class: 'outreach__draft' }, [
      el('div', { class: 'outreach__row' }, [
        tick,
        el('span', { class: 'outreach__address', title: d.address, text: d.address }),
        el('span', { class: `outreach__chip outreach__chip--${meta.tone}`, text: meta.label }),
        job ? el('span', { class: 'outreach__job muted', title: job, text: job }) : null,
        when ? el('span', { class: 'outreach__when muted', title: exactTime(d.sentAt ?? d.writtenAt), text: when }) : null,
      ]),
      el('details', { class: 'outreach__email' }, [
        el('summary', { class: 'outreach__subject', text: d.subject }),
        el('pre', { class: 'outreach__body', text: d.body }),
        d.error ? el('p', { class: 'outreach__error', text: d.error }) : null,
      ]),
    ]);
  }

  function render() {
    if (!data) return;
    const { setup: s, counts, status: job } = data;
    const sendable = counts.draft + counts.failed;
    const ready = s.gmail && s.resume.ok;
    setup.replaceChildren(
      setupItem(s.gmail, s.gmail ? `Gmail: sending from ${s.address}.` : 'Gmail: not set. Add GMAIL_ADDRESS and GMAIL_APP_PASSWORD to .env (see the README), then reload this page.'),
      setupItem(s.resume.ok, s.resume.ok ? `Resume: ${s.resume.filename} goes with every email.` : `Resume: ${s.resume.problem}.`),
      setupItem(s.sentToday < s.maxPerDay, `Today: ${number(s.sentToday)} of ${number(s.maxPerDay)} sent.`),
      setupItem(counts.waiting === 0, counts.waiting === 0 ? 'Every address has an email written.' : `${plural(counts.waiting, 'address has', 'addresses have')} no email written yet.`),
    );
    const going = job.state !== 'idle';
    writeButton.disabled = going || acting || counts.waiting === 0;
    testButton.disabled = going || acting || !ready || counts.draft + counts.failed + counts.skipped === 0;
    sendButton.disabled = going || acting || !ready || sendable === 0;
    sendButton.lastElementChild?.replaceChildren(sendable > 0 ? `Send all ${number(sendable)}` : 'Send all');
    stopButton.hidden = !going;
    status.textContent = statusLine(job);
    drafts.replaceChildren(...data.drafts.map(draftItem));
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
      render();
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

  async function sendTest() {
    const result = await act('/api/emails/test', {});
    if (result?.sentTo) toast.ok(`A test went to ${result.sentTo}. Check your inbox.`);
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
    unmount() {
      window.clearTimeout(timer);
    },
  };
}
