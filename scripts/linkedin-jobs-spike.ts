import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { loadConfig } from '../src/config/env';
import { redact, stripHtml } from '../src/core/captures';
import { redactContacts } from '../src/core/contacts';
import { stripTerminalControls } from '../src/core/terminal-text';
import { LINKEDIN_PROFILE_DIR, LINKEDIN_SELECTORS } from '../src/portals/linkedin/selectors';
import { isCheckPage, launchLinkedIn, probeSession } from '../src/portals/linkedin/session';
import { pause, SMALL_PAUSE, stepPace } from '../src/runner/delays';

/**
 * The study of LinkedIn's jobs pages: `npm run spike:linkedin-jobs -- <step>`. Each step opens the saved LinkedIn profile,
 * saves a masked copy of what it visits under data/linkedin/study/<step>-<time>/, prints the page's structure, and closes the
 * browser.
 *
 *   search "<words>" "<place>" [start]   the Easy Apply search results: nothing is pressed, the list is scrolled
 *   job <id>                             one job's page: nothing is pressed
 *   form <id> [steps]                    presses Easy Apply, reads each step of the form, presses Next while the step lets it
 *                                        (never Review's Submit), then closes the form and discards it: nothing is sent
 *
 * What it prints is structure: tags, attributes, control labels, and counts. The saved copies keep job texts and have emails and
 * phone numbers masked; they live under the gitignored data folder.
 */
const config = loadConfig({ requireAi: false, requireKeywords: false });
const STUDY_DIR = join(config.run.dataDir, 'linkedin', 'study');
const SETTLE_MS = 5000;
const pace = stepPace(config.linkedin.posts);

function stamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function stepDir(step: string): Promise<string> {
  const dir = join(STUDY_DIR, `jobs-${step}-${stamp()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

async function save(dir: string, name: string, html: string): Promise<void> {
  const masked = redactContacts(redact(stripHtml(html)));
  await writeFile(join(dir, `${name}.html`), masked, 'utf8');
  console.log(`[saved] ${join(dir, `${name}.html`)} (${masked.length} chars)`);
}

function show(label: string, value: unknown): void {
  console.log(`${label}: ${stripTerminalControls(JSON.stringify(value))}`);
}

async function open(page: Page, url: string): Promise<void> {
  console.log(`[open] ${new URL(url).pathname}`);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(SETTLE_MS);
  if (await isCheckPage(page)) throw new Error('LinkedIn is showing a check; pass it with npm run browser:linkedin and run the step again');
  console.log(`landing path: ${new URL(page.url()).pathname}${new URL(page.url()).search.slice(0, 80)}`);
}

/** In-page: a histogram of an attribute's values under a root, most common first. */
const HISTOGRAM = `(root, attr, cap) => {
  const counts = {};
  for (const el of root.querySelectorAll('[' + attr + ']')) { const v = (el.getAttribute(attr) || '').slice(0, 60); counts[v] = (counts[v] || 0) + 1; }
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, cap);
}`;

/** In-page: what an element is, without its text: tag, id, role, a few attributes, and the start of its class. */
const DESCRIBE = `(el) => {
  if (!el) return null;
  const out = { tag: el.tagName.toLowerCase() };
  for (const a of ['id', 'role', 'type', 'name', 'aria-label', 'aria-labelledby', 'aria-describedby', 'aria-required', 'aria-invalid', 'aria-checked', 'aria-disabled', 'aria-expanded', 'aria-autocomplete', 'data-view-name', 'data-testid', 'data-test-modal', 'data-job-id', 'data-occludable-job-id', 'componentkey', 'href', 'for', 'required', 'disabled', 'placeholder', 'inputmode', 'maxlength', 'min', 'max']) {
    const v = el.getAttribute(a);
    if (v !== null) out[a] = v.slice(0, 140);
  }
  const data = Array.from(el.attributes).map((x) => x.name).filter((n) => n.startsWith('data-') && !(n in out));
  if (data.length) out.dataAttrs = data.slice(0, 12);
  if (typeof el.className === 'string' && el.className) out.cls = el.className.slice(0, 110);
  return out;
}`;

async function studySearch(page: Page, words: string, place: string, start: string): Promise<void> {
  const dir = await stepDir('search');
  const url = new URL('https://www.linkedin.com/jobs/search/');
  url.searchParams.set('keywords', words);
  if (place) url.searchParams.set('location', place);
  url.searchParams.set('f_AL', 'true');
  url.searchParams.set('f_TPR', 'r604800');
  url.searchParams.set('sortBy', 'DD');
  if (start !== '0') url.searchParams.set('start', start);
  // A whole address in place of the words is opened as it is, to study which parameters the page keeps.
  await open(page, words.startsWith('https://www.linkedin.com/jobs/') ? words : url.toString());
  const read = `(() => {
    const histogram = ${HISTOGRAM};
    const describe = ${DESCRIBE};
    const links = Array.from(document.querySelectorAll('a[href*="/jobs/view/"]'));
    const ids = new Set(links.map((a) => (/\\/jobs\\/view\\/(?:[^/?]*-)?(\\d+)/.exec(a.getAttribute('href') || '') || [])[1]).filter(Boolean));
    const chain = (el) => { const out = []; for (let n = el, i = 0; n && n !== document.body && i < 9; n = n.parentElement, i += 1) out.push(describe(n)); return out; };
    const firstCard = document.querySelector('[data-job-id], [data-occludable-job-id]');
    const cardOf = (a) => a.closest('li, [role="listitem"], [data-job-id]');
    const cardTexts = links.slice(0, 3).map((a) => { const card = cardOf(a); return card ? { lines: (card.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean).slice(0, 12), linkCount: card.querySelectorAll('a').length } : null; });
    const scrollers = Array.from(document.querySelectorAll('*')).filter((el) => { const s = getComputedStyle(el); return (s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 200 && el.clientHeight > 300; }).slice(0, 6).map((el) => ({ ...describe(el), clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, jobLinks: el.querySelectorAll('a[href*="/jobs/view/"]').length }));
    const buttons = Array.from(document.querySelectorAll('button, a[role="button"]')).map((b) => ({ label: b.getAttribute('aria-label') || '', text: (b.innerText || '').trim().slice(0, 40) })).filter((b) => /page|next|previous|easy apply|apply|see more jobs|dismiss/i.test(b.label + ' ' + b.text)).slice(0, 40);
    return {
      title: document.title.replace(/\\d+/g, '#').slice(0, 80),
      query: location.search.slice(0, 400),
      cards: Array.from(document.querySelectorAll('div[role="button"][componentkey^="job-card-component-ref-"]')).map((card) => ({ id: (card.getAttribute('componentkey') || '').replace('job-card-component-ref-', ''), lines: Array.from(card.querySelectorAll('p')).map((p) => (p.innerText || '').trim().split('\\n').join(' / ').slice(0, 60)).filter(Boolean).slice(0, 9) })).slice(0, 30),
      resultsLine: ((document.body.innerText || '').match(/[0-9,+]+ results?/i) || [])[0] || null,
      jobLinks: links.length, distinctIds: ids.size, sampleIds: Array.from(ids).slice(0, 5),
      dataJobId: document.querySelectorAll('[data-job-id]').length,
      occludable: document.querySelectorAll('[data-occludable-job-id]').length,
      listitems: document.querySelectorAll('[role="listitem"]').length,
      li: document.querySelectorAll('main li').length,
      firstLinkChain: links[0] ? chain(links[0]) : null,
      firstCard: describe(firstCard),
      cardTexts,
      scrollers,
      buttons,
      viewNames: histogram(document, 'data-view-name', 40),
      testIds: histogram(document, 'data-testid', 40),
      componentKeys: document.querySelectorAll('[componentkey]').length,
      iframes: Array.from(document.querySelectorAll('iframe')).map((f) => ({ src: (f.getAttribute('src') || '').slice(0, 80), title: f.getAttribute('title') })),
      detailPane: { jobDetails: !!document.querySelector('#job-details'), easyApplyButtons: Array.from(document.querySelectorAll('button, a')).filter((b) => /easy apply/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || ''))).slice(0, 4).map(describe) },
      noResults: /no matching jobs|no results found/i.test(document.body.innerText || ''),
    };
  })()`;
  const first = await page.evaluate(read);
  for (const [key, value] of Object.entries(first as Record<string, unknown>)) show(key, value);
  await save(dir, 'search', await page.content());
  // The list loads more cards as it scrolls; only its scroll position is set.
  for (let n = 1; n <= 4; n += 1) {
    await pause(SMALL_PAUSE);
    const after = await page.evaluate(`(() => {
      const scroller = Array.from(document.querySelectorAll('*')).filter((el) => { const s = getComputedStyle(el); return (s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 200 && el.querySelectorAll('a[href*="/jobs/view/"]').length > 2; }).sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0] || document.scrollingElement;
      scroller.scrollTop = scroller.scrollTop + scroller.clientHeight * 0.9;
      return { scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight };
    })()`);
    await page.waitForTimeout(2500);
    const count = await page.evaluate(`(() => { const ids = new Set(Array.from(document.querySelectorAll('a[href*="/jobs/view/"]')).map((a) => (/(\\d{6,})/.exec(a.getAttribute('href') || '') || [])[1]).filter(Boolean)); return ids.size; })()`);
    show(`after scroll ${n}`, { ...(after as object), distinctIds: count });
  }
  const pager = await page.evaluate(`(() => { const describe = ${DESCRIBE}; return Array.from(document.querySelectorAll('button, a')).filter((b) => /^(page \\d+|view next page|next|previous|view previous page)$/i.test((b.getAttribute('aria-label') || (b.innerText || '')).trim())).slice(0, 14).map((b) => ({ ...describe(b), text: (b.innerText || '').trim().slice(0, 20), chain: (() => { const p = b.closest('ul, nav, div[class*="pagination"]'); return describe(p); })() })); })()`);
  show('pager', pager);
  await save(dir, 'search-scrolled', await page.content());
}

const JOB_READ = `(() => {
  const describe = ${DESCRIBE};
  const histogram = ${HISTOGRAM};
  const controls = Array.from(document.querySelectorAll('button, a')).filter((b) => /apply|applied|save|application/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '').slice(0, 60))).slice(0, 14).map((b) => ({ ...describe(b), text: (b.innerText || '').trim().slice(0, 50), visible: !!(b.offsetWidth || b.offsetHeight) }));
  const about = Array.from(document.querySelectorAll('h1, h2, h3')).map((h) => ({ tag: h.tagName, text: (h.innerText || '').trim().slice(0, 50), parent: describe(h.parentElement) })).slice(0, 20);
  const candidates = ['#job-details', '.jobs-description', '.jobs-description__content', '[data-testid="expandable-text-box"]', 'article', '[data-view-name*="description"]', '[class*="description"]'].map((sel) => { const els = document.querySelectorAll(sel); return { sel, count: els.length, firstLength: els[0] ? (els[0].innerText || '').length : 0, first: describe(els[0]) }; });
  const text = document.body.innerText || '';
  return {
    title: document.title.slice(0, 90),
    h1: Array.from(document.querySelectorAll('h1')).map((h) => (h.innerText || '').trim().slice(0, 80)),
    controls, about, candidates,
    appliedText: (/(applied \\d+[^\\n]{0,30}ago|application submitted|applied on[^\\n]{0,30}|no longer accepting applications|application viewed)/i.exec(text) || [])[0] || null,
    limitText: (/[^\\n]{0,80}(limit|too many)[^\\n]{0,80}/i.exec(text) || [])[0] || null,
    topCardLines: (() => { const h = document.querySelector('h1'); const box = h && (h.closest('[class*="top-card"], section, [data-view-name]') || h.parentElement && h.parentElement.parentElement); return box ? (box.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean).slice(0, 14) : null; })(),
    viewNames: histogram(document, 'data-view-name', 40),
    testIds: histogram(document, 'data-testid', 30),
    iframes: Array.from(document.querySelectorAll('iframe')).map((f) => ({ src: (f.getAttribute('src') || '').slice(0, 80), title: f.getAttribute('title') })),
  };
})()`;

async function studyJob(page: Page, id: string): Promise<void> {
  const dir = await stepDir('job');
  await open(page, `https://www.linkedin.com/jobs/view/${id}/`);
  const read = await page.evaluate(JOB_READ);
  for (const [key, value] of Object.entries(read as Record<string, unknown>)) show(key, value);
  await save(dir, 'job', await page.content());
}

/** In-page: the open dialog's structure: its own attributes, heading, progress, every field with its label, and its buttons. */
const FORM_READ = `(() => {
  const describe = ${DESCRIBE};
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"], dialog, [data-test-modal]')).filter((d) => d.offsetWidth || d.offsetHeight);
  const dialog = dialogs[dialogs.length - 1];
  if (!dialog) return { dialogs: 0, frames: Array.from(document.querySelectorAll('iframe')).map((f) => ({ src: (f.getAttribute('src') || '').slice(0, 100), title: f.getAttribute('title') })) };
  const labelOf = (el) => {
    const id = el.getAttribute('id');
    const forLabel = id ? dialog.querySelector('label[for="' + CSS.escape(id) + '"]') : null;
    const by = (el.getAttribute('aria-labelledby') || '').split(' ').map((x) => document.getElementById(x)).filter(Boolean).map((x) => (x.innerText || '').trim()).join(' | ');
    const fieldset = el.closest('fieldset');
    const legend = fieldset ? fieldset.querySelector('legend') : null;
    return { label: forLabel ? (forLabel.innerText || '').trim().slice(0, 160) : null, labelledby: by ? by.slice(0, 160) : null, legend: legend ? (legend.innerText || '').trim().slice(0, 160) : null, wrap: (el.closest('label') ? (el.closest('label').innerText || '').trim().slice(0, 80) : null) };
  };
  const fields = Array.from(dialog.querySelectorAll('input, select, textarea, [role="combobox"], [role="radio"], [role="checkbox"], [role="listbox"], [contenteditable="true"]')).map((el) => ({
    ...describe(el), ...labelOf(el),
    hasValue: el.tagName === 'SELECT' ? el.selectedIndex : (typeof el.value === 'string' ? el.value.length > 0 : null),
    checked: 'checked' in el ? el.checked : null,
    options: el.tagName === 'SELECT' ? Array.from(el.options).map((o) => (o.textContent || '').trim().slice(0, 40)).slice(0, 12) : undefined,
    visible: !!(el.offsetWidth || el.offsetHeight),
    container: describe(el.closest('[data-test-form-element], [class*="form-element"], fieldset, [data-testid]')),
  }));
  const errors = Array.from(dialog.querySelectorAll('[role="alert"], [aria-live], [class*="error"], [class*="feedback"]')).filter((e) => (e.innerText || '').trim()).slice(0, 10).map((e) => ({ ...describe(e), text: (e.innerText || '').trim().slice(0, 120) }));
  return {
    dialogs: dialogs.length,
    dialog: describe(dialog),
    headings: Array.from(dialog.querySelectorAll('h1, h2, h3, h4, legend')).map((h) => ({ tag: h.tagName, id: h.id || null, text: (h.innerText || '').trim().slice(0, 80) })).slice(0, 14),
    progress: Array.from(dialog.querySelectorAll('progress, [role="progressbar"], [aria-valuenow]')).map((p) => ({ ...describe(p), value: p.getAttribute('value') || p.getAttribute('aria-valuenow'), max: p.getAttribute('max') || p.getAttribute('aria-valuemax') })),
    fields,
    buttons: Array.from(dialog.querySelectorAll('button, a[role="button"], [role="button"]')).map((b) => ({ ...describe(b), text: (b.innerText || '').trim().slice(0, 50), visible: !!(b.offsetWidth || b.offsetHeight) })).slice(0, 30),
    errors,
    resumeCards: Array.from(dialog.querySelectorAll('[class*="document"], [class*="resume"], [data-testid*="resume"], [data-testid*="document"]')).slice(0, 6).map(describe),
    shadowHosts: Array.from(dialog.querySelectorAll('*')).filter((e) => e.shadowRoot).length,
    iframes: Array.from(dialog.querySelectorAll('iframe')).length,
    textLength: (dialog.innerText || '').length,
  };
})()`;

async function studyForm(page: Page, id: string, maxSteps: number): Promise<void> {
  const dir = await stepDir('form');
  await open(page, `https://www.linkedin.com/jobs/view/${id}/`);
  const job = (await page.evaluate(JOB_READ)) as { controls: unknown };
  show('controls', job.controls);
  const easy = page.locator('button, a').filter({ hasText: /easy apply/i }).filter({ visible: true }).first();
  if ((await easy.count()) === 0) {
    console.log('no visible Easy Apply control on this job; nothing pressed');
    return;
  }
  await pace();
  console.log('[press] Easy Apply');
  await easy.click();
  await page.waitForTimeout(SETTLE_MS);
  console.log(`after press path: ${new URL(page.url()).pathname}${new URL(page.url()).search.slice(0, 60)}; pages: ${page.context().pages().length}`);
  show('frames', page.frames().map((f) => new URL(f.url() || 'about:blank').pathname.slice(0, 60)));
  for (let step = 1; step <= maxSteps; step += 1) {
    const read = (await page.evaluate(FORM_READ)) as { dialogs: number; buttons?: Array<{ text: string; 'aria-label'?: string; visible: boolean; disabled?: string }> };
    console.log(`--- step ${step} ---`);
    for (const [key, value] of Object.entries(read)) show(key, value);
    const dialogHtml = await page.evaluate(`(() => { const d = Array.from(document.querySelectorAll('[role="dialog"], dialog, [data-test-modal]')).filter((x) => x.offsetWidth || x.offsetHeight).pop(); return d ? d.outerHTML : ''; })()`);
    await save(dir, `step-${step}`, String(dialogHtml));
    if (read.dialogs === 0) break;
    const labels = (read.buttons ?? []).filter((b) => b.visible).map((b) => `${b['aria-label'] ?? ''} ${b.text}`.toLowerCase());
    // Submit is never pressed: the study ends at the step that offers it.
    if (labels.some((label) => /submit application/.test(label))) {
      console.log('this step offers Submit application; the study stops here without pressing it');
      break;
    }
    const next = page.locator('[role="dialog"] button, dialog button').filter({ hasText: /^\s*(next|continue|review)\s*$/i }).filter({ visible: true }).first();
    if ((await next.count()) === 0) {
      console.log('no Next or Review button on this step');
      break;
    }
    await pace();
    console.log(`[press] ${(await next.innerText()).trim()}`);
    await next.click();
    await page.waitForTimeout(3500);
    const errors = await page.evaluate(`(() => Array.from(document.querySelectorAll('[role="dialog"] [role="alert"], dialog [role="alert"], [role="dialog"] [aria-invalid="true"], [role="dialog"] [class*="error"]')).filter((e) => e.offsetWidth || e.offsetHeight).length)()`);
    if (Number(errors) > 0) {
      console.log(`the step did not advance: ${String(errors)} error marker(s); reading it once more and stopping`);
      const again = await page.evaluate(FORM_READ);
      show('with errors', (again as { errors?: unknown }).errors);
      show('fields with errors', ((again as { fields?: Array<Record<string, unknown>> }).fields ?? []).filter((f) => f['aria-invalid'] === 'true' || f['aria-describedby']));
      await save(dir, `step-${step}-errors`, String(await page.evaluate(`(() => { const d = Array.from(document.querySelectorAll('[role="dialog"], dialog, [data-test-modal]')).filter((x) => x.offsetWidth || x.offsetHeight).pop(); return d ? d.outerHTML : ''; })()`)));
      break;
    }
  }
  // Closing: the dialog's own close control, then whatever the "save this application?" question offers that discards.
  await pause(SMALL_PAUSE);
  const close = page.locator('[role="dialog"] button, dialog button').filter({ visible: true }).and(page.locator('[aria-label*="Dismiss" i], [aria-label*="Close" i]')).first();
  if ((await close.count()) > 0) {
    console.log('[press] the dialog\'s close control');
    await close.click();
    await page.waitForTimeout(2500);
    const confirm = await page.evaluate(FORM_READ);
    console.log('--- after close ---');
    show('dialog', (confirm as { dialog?: unknown }).dialog);
    show('headings', (confirm as { headings?: unknown }).headings);
    show('buttons', (confirm as { buttons?: unknown }).buttons);
    const discard = page.locator('[role="dialog"] button, [role="alertdialog"] button, dialog button').filter({ hasText: /^\s*discard\s*$/i }).filter({ visible: true }).first();
    if ((await discard.count()) > 0) {
      await pause(SMALL_PAUSE);
      console.log('[press] Discard');
      await discard.click();
      await page.waitForTimeout(2000);
    } else {
      console.log('no Discard button showed');
    }
  } else {
    console.log('no close control found on the dialog');
  }
  show('dialogs left', await page.evaluate(`document.querySelectorAll('[role="dialog"], dialog[open]').length`));
  await save(dir, 'after', await page.content());
}

const [step, a, b, c] = process.argv.slice(2);
if (!step || !['search', 'job', 'form'].includes(step) || !a) {
  console.error('Usage: npm run spike:linkedin-jobs -- search "<words>" "<place>" [start] | job <id> | form <id> [steps]');
  process.exit(2);
}
if (step !== 'search' && !/^\d{6,}$/.test(a)) {
  console.error('The job id is the number in the job\'s address.');
  process.exit(2);
}

await mkdir(STUDY_DIR, { recursive: true });
const { context, page } = await launchLinkedIn({ userDataDir: LINKEDIN_PROFILE_DIR(config.run.dataDir), headless: false });
context.setDefaultTimeout(30000);
try {
  if (!(await probeSession(page))) throw new Error('LinkedIn is not logged in; log in with npm run browser:linkedin and run the step again');
  console.log(`loggedInMarker visible: ${await page.locator(LINKEDIN_SELECTORS.loggedInMarker).first().isVisible().catch(() => false)}`);
  if (step === 'search') await studySearch(page, a, b ?? '', c ?? '0');
  else if (step === 'job') await studyJob(page, a);
  else await studyForm(page, a, Number(b ?? '6'));
} catch (err) {
  console.error(`error: ${stripTerminalControls(err instanceof Error ? err.message : String(err))}`);
  process.exitCode = 1;
} finally {
  await context.close();
}
