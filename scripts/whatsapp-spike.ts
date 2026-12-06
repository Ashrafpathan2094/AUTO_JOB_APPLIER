import type { Page } from 'playwright';
import { loadConfig } from '../src/config/env';
import { loadProfile } from '../src/config/profile';
import { stripTerminalControls } from '../src/core/terminal-text';
import { findResumePdf } from '../src/email/resume-pdf';
import { launchNaukri } from '../src/portals/naukri/session';
import { WHATSAPP_SELECTORS, WHATSAPP_URLS } from '../src/portals/whatsapp/selectors';
import { WHATSAPP_PROFILE_DIR } from '../src/portals/whatsapp/session';
import { pause, randomDelayMs, sleep, SMALL_PAUSE } from '../src/runner/delays';

/**
 * The study of WhatsApp Web: `npm run spike:whatsapp -- <step>`. Each step opens the saved WhatsApp profile
 * (data/whatsapp/browser-profile), prints the STRUCTURE of the controls it meets, and closes the browser.
 *
 *   login [minutes]   opens WhatsApp Web and waits for you to link this browser (WhatsApp on your phone > Linked devices >
 *                     Link a device > scan the code in the window); prints what the page shows before and after
 *   chat              opens the chat with your own number (profile.yaml's phone), reads the message box and its buttons, types
 *                     two letters into the box to see the Send button and takes them out again, opens the attach menu and
 *                     reads it, puts your resume PDF in the document preview and reads that, then closes the preview and
 *                     discards it: nothing is sent
 *   rows [test]       opens the chat with your own number (with `test`, the chat of WHATSAPP_TEST_NUMBER, where the tool's
 *                     own test messages are) and reads the shape of its last messages (whose they are, which status they
 *                     show), never their text
 *   invalid           opens a chat with a number that cannot exist and reads what WhatsApp says
 *
 * Nothing is saved: no page copy, no screenshot. What is printed is the controls' own attributes (labels, icons, roles) from
 * the message box, the menus, and the dialogs only; never a chat, a contact's name, a number, or the linking code. Your own
 * name is masked wherever a label holds it.
 */
const config = loadConfig({ requireAi: false, requireKeywords: false });
const profile = loadProfile(config.profilePath);
const PROFILE_DIR = WHATSAPP_PROFILE_DIR(config.run.dataDir);
const HOME = WHATSAPP_URLS.home;

const nameWords = profile.personal.fullName.split(/\s+/).filter((word) => word.length > 2);
/** A label with the owner's name, any run of five or more digits, and anything after an at sign taken out. */
function safe(text: string): string {
  let out = stripTerminalControls(text);
  for (const word of nameWords) out = out.split(new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')).join('[NAME]');
  return out.replace(/\+?\d[\d\s().-]{4,}\d/g, '[number]').replace(/\S*@\S*/g, '[at]').slice(0, 90);
}

function show(label: string, value: unknown): void {
  console.log(`${label}: ${safe(JSON.stringify(value)).length < 90 ? safe(JSON.stringify(value)) : stripTerminalControls(JSON.stringify(value, (_key, item: unknown) => (typeof item === 'string' ? safe(item) : item)))}`);
}

const step = (): Promise<void> => sleep(randomDelayMs(3000, 7000));

/** The owner's own number as WhatsApp's address wants it: digits only, with the country code (India's when none is written). */
function ownDigits(): string {
  const raw = profile.personal.phone.trim();
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return digits;
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  return digits;
}

/** In-page: what one control is: its tag and the attributes that say what it does. Never its text, title of a chat, or ids of chats. */
const DESCRIBE = `(el) => {
  const out = { tag: el.tagName.toLowerCase() };
  for (const a of ['role', 'type', 'aria-label', 'aria-placeholder', 'aria-expanded', 'aria-haspopup', 'aria-disabled', 'data-icon', 'data-tab', 'data-testid', 'data-lexical-editor', 'contenteditable', 'accept', 'multiple', 'disabled', 'tabindex', 'spellcheck', 'title', 'data-animate-modal-popup', 'data-animate-dropdown-item']) {
    const v = el.getAttribute(a);
    if (v !== null) out[a] = v.slice(0, 80);
  }
  const icon = el.querySelector && el.querySelector('[data-icon]');
  if (icon && !out['data-icon']) out.icon = icon.getAttribute('data-icon');
  return out;
}`;

/** In-page: the controls under a root. */
const CONTROLS = `(root) => {
  const describe = ${DESCRIBE};
  return Array.from(root.querySelectorAll('button, [role="button"], [contenteditable="true"], input, [role="textbox"], [role="menuitem"], [role="menu"], [role="listbox"]')).slice(0, 40).map(describe);
}`;

async function landing(page: Page): Promise<void> {
  const read = await page.evaluate(`(() => {
    const controls = ${CONTROLS};
    const text = (document.body.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean);
    return {
      title: document.title,
      canvases: Array.from(document.querySelectorAll('canvas')).map((c) => ({ label: c.getAttribute('aria-label'), role: c.getAttribute('role'), width: c.width, inDataRef: !!c.closest('[data-ref]') })),
      dataRefHolders: document.querySelectorAll('[data-ref]').length,
      headings: Array.from(document.querySelectorAll('h1, h2, h3')).map((h) => (h.innerText || '').trim().slice(0, 70)).slice(0, 8),
      lines: text.slice(0, 14).map((s) => s.slice(0, 80)),
      controls: controls(document),
      ids: Array.from(document.querySelectorAll('[id]')).map((e) => e.id).filter((id) => /^[a-z][a-z-]{1,24}$/i.test(id)).slice(0, 30),
    };
  })()`);
  for (const [key, value] of Object.entries(read as Record<string, unknown>)) show(key, value);
}

/** In-page: which of the marks of a linked, loaded WhatsApp Web show. */
const LOGGED_IN = `(() => {
  const marks = { paneSide: '#pane-side', side: '#side', chatList: '[aria-label="Chat list" i]', chatListTestId: '[data-testid="chat-list"]', newChat: '[aria-label="New chat" i], [data-icon="new-chat-outline"], [data-icon="new-chat"]', searchBox: '#side [contenteditable="true"], #side [role="textbox"]' };
  const out = {};
  for (const [name, selector] of Object.entries(marks)) out[name] = document.querySelectorAll(selector).length;
  out.qr = document.querySelectorAll('canvas').length;
  out.progress = document.querySelectorAll('progress').length;
  return out;
})()`;

const isLinked = (marks: Record<string, number>): boolean => (marks.paneSide ?? 0) + (marks.side ?? 0) + (marks.chatList ?? 0) + (marks.chatListTestId ?? 0) > 0;

async function waitLinked(page: Page, minutes: number): Promise<boolean> {
  const deadline = Date.now() + minutes * 60_000;
  let told = false;
  while (Date.now() < deadline) {
    const marks = (await page.evaluate(LOGGED_IN).catch(() => ({}))) as Record<string, number>;
    if (isLinked(marks)) return true;
    if (!told) {
      console.log(`Waiting up to ${minutes} minutes for you to link this browser: on your phone, WhatsApp > Linked devices > Link a device, and scan the code in the window.`);
      told = true;
    }
    await sleep(2000);
  }
  return false;
}

/** In-page: the outer structure of a linked page: counts only, and the controls of the bars, never the chats. */
const SHELL = `(() => {
  const controls = ${CONTROLS};
  const describe = ${DESCRIBE};
  const side = document.querySelector('#side');
  const main = document.querySelector('#main');
  const sideHeader = side ? side.querySelector('header') || (side.previousElementSibling && side.previousElementSibling.tagName === 'HEADER' ? side.previousElementSibling : null) : null;
  return {
    title: document.title.replace(/\\(\\d+\\)/, '(n)'),
    ids: Array.from(document.querySelectorAll('[id]')).map((e) => e.id).filter((id) => /^[a-z][a-z-]{1,24}$/i.test(id)).slice(0, 30),
    headers: document.querySelectorAll('header').length,
    footers: document.querySelectorAll('footer').length,
    mainOpen: !!main,
    sideHeaderControls: sideHeader ? controls(sideHeader) : null,
    topButtons: Array.from(document.querySelectorAll('header button, header [role="button"]')).slice(0, 14).map(describe),
    dialogs: Array.from(document.querySelectorAll('[role="dialog"]')).length,
    iconsOutsideChats: Array.from(new Set(Array.from(document.querySelectorAll('header [data-icon], footer [data-icon]')).map((e) => e.getAttribute('data-icon')))).slice(0, 40),
  };
})()`;

async function login(page: Page, minutes: number): Promise<void> {
  console.log('[open] WhatsApp Web');
  await page.goto(HOME, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(8000);
  const before = (await page.evaluate(LOGGED_IN)) as Record<string, number>;
  show('marks at first', before);
  if (!isLinked(before)) {
    console.log('--- the page before linking ---');
    await landing(page);
  }
  const linked = await waitLinked(page, minutes);
  console.log(`linked: ${linked}`);
  if (!linked) return;
  // The chats take a while to load after a first link.
  await page.waitForTimeout(6000);
  show('marks when linked', await page.evaluate(LOGGED_IN));
  console.log('--- the linked page (bars only) ---');
  const shell = await page.evaluate(SHELL);
  for (const [key, value] of Object.entries(shell as Record<string, unknown>)) show(key, value);
}

/** In-page: the open chat's footer: the message box and its buttons. */
const FOOTER = `(() => {
  const controls = ${CONTROLS};
  const describe = ${DESCRIBE};
  const main = document.querySelector('#main');
  const footer = main ? main.querySelector('footer') : document.querySelector('footer');
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
  return {
    mainOpen: !!main,
    footer: footer ? controls(footer) : null,
    footerIcons: footer ? Array.from(footer.querySelectorAll('[data-icon]')).map((e) => e.getAttribute('data-icon')) : null,
    boxes: Array.from(document.querySelectorAll('#main [contenteditable="true"]')).map(describe),
    mainHeaderButtons: main && main.querySelector('header') ? Array.from(main.querySelector('header').querySelectorAll('button, [role="button"]')).length : 0,
    dialogs: dialogs.map((d) => ({ lines: (d.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean).slice(0, 6).map((s) => s.slice(0, 90)), controls: controls(d) })),
    fileInputs: Array.from(document.querySelectorAll('input[type="file"]')).map(describe),
  };
})()`;

async function openChat(page: Page, digits: string): Promise<void> {
  await pause(SMALL_PAUSE);
  console.log('[open] a chat by its number');
  await page.goto(WHATSAPP_URLS.send(digits), { waitUntil: 'domcontentloaded' });
  // Either the chat's message box shows, or a dialog says the number is not on WhatsApp.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const state = (await page.evaluate(`({ box: document.querySelectorAll('#main footer [contenteditable="true"]').length, dialogs: Array.from(document.querySelectorAll('[role="dialog"]')).map((d) => (d.innerText || '').slice(0, 60)) })`).catch(() => ({ box: 0, dialogs: [] }))) as { box: number; dialogs: string[] };
    if (state.box > 0) break;
    if (state.dialogs.some((line) => /invalid|not on whatsapp|isn.t on whatsapp/i.test(line))) break;
    await sleep(1000);
  }
  await page.waitForTimeout(2500);
}

async function chat(page: Page): Promise<void> {
  await page.goto(HOME, { waitUntil: 'domcontentloaded' });
  if (!(await waitLinked(page, 2))) throw new Error('this browser is not linked to WhatsApp; run the login step first');
  await openChat(page, ownDigits());
  console.log('--- the chat with your own number: the message box ---');
  const footer = await page.evaluate(FOOTER);
  for (const [key, value] of Object.entries(footer as Record<string, unknown>)) show(key, value);

  // What the footer offers once the box holds text: two letters are typed, the footer read, and the letters taken out again.
  const box = page.locator('#main footer [contenteditable="true"][role="textbox"]').first();
  await pause(SMALL_PAUSE);
  console.log('[type] two letters into the message box (taken out again, never sent)');
  await box.click();
  await page.keyboard.type('ok', { delay: 120 });
  await page.waitForTimeout(1200);
  const typed = (await page.evaluate(FOOTER)) as { footer?: unknown };
  show('footer with text', typed.footer);
  await pause(SMALL_PAUSE);
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(800);
  show('box length after clearing', await box.evaluate((el) => (el.textContent ?? '').length));

  // The attach menu: what it offers, and the file boxes behind it.
  const attach = page.locator('#main footer').locator('button, [role="button"]').filter({ has: page.locator('[data-icon*="plus" i], [data-icon*="clip" i], [data-icon*="attach" i]') }).first();
  const byLabel = page.locator('#main footer').locator('[aria-label*="Attach" i], [title*="Attach" i]').first();
  const target = (await attach.count()) > 0 ? attach : byLabel;
  if ((await target.count()) === 0) {
    console.log('no attach control found in the footer');
    return;
  }
  await page.evaluate(`(() => { window.__seen = new WeakSet(document.querySelectorAll('*')); })()`);
  await step();
  console.log('[press] attach');
  await target.click();
  await page.waitForTimeout(2000);
  const menu = await page.evaluate(`(() => {
    const describe = ${DESCRIBE};
    const fresh = Array.from(document.querySelectorAll('[role="menu"], [role="menu"] [role="menuitem"], [role="menu"] button, [role="menu"] li, [role="menu"] input')).filter((el) => !window.__seen.has(el));
    return {
      fresh: fresh.slice(0, 30).map((el) => ({ ...describe(el), text: el.tagName === 'INPUT' ? undefined : (el.innerText || '').trim().split('\\n')[0].slice(0, 40) })),
      fileInputs: Array.from(document.querySelectorAll('input[type="file"]')).map((el) => ({ ...describe(el), near: ((el.closest('li, [role="menuitem"], [role="button"], button') || {}).innerText || '').trim().split('\\n')[0].slice(0, 40), fresh: !window.__seen.has(el) })),
    };
  })()`);
  console.log('--- the attach menu ---');
  for (const [key, value] of Object.entries(menu as Record<string, unknown>)) show(key, value);

  // The document preview: the resume PDF is put in the file box that takes any file. Nothing is sent: the preview is closed.
  const resume = await findResumePdf(config.email.resumeDir);
  if (!resume.ok) {
    console.log(`no resume PDF to study the document preview with (${resume.problem})`);
    await page.keyboard.press('Escape');
    return;
  }
  const documentItem = page.locator(WHATSAPP_SELECTORS.menuDocument).first();
  if ((await documentItem.count()) === 0) {
    console.log('no Document item in the attach menu');
    await page.keyboard.press('Escape');
    return;
  }
  await page.evaluate(`(() => { window.__seen = new WeakSet(document.querySelectorAll('*')); })()`);
  await pause(SMALL_PAUSE);
  console.log('[press] Document, and give the file chooser the resume PDF (not sent)');
  const chooser = page.waitForEvent('filechooser', { timeout: 10000 }).then(
    (found) => found,
    () => undefined,
  );
  await documentItem.click();
  const opened = await chooser;
  show('file chooser', { opened: opened !== undefined, multiple: opened?.isMultiple() ?? null, fileBoxesNow: await page.locator('input[type="file"]').count() });
  if (opened === undefined) {
    await page.keyboard.press('Escape');
    return;
  }
  await opened.setFiles(resume.path);
  await page.waitForTimeout(4000);
  const preview = await page.evaluate(`(() => {
    const describe = ${DESCRIBE};
    const fresh = Array.from(document.querySelectorAll('button, [role="button"], [contenteditable="true"], [role="textbox"], [data-icon], input')).filter((el) => !window.__seen.has(el) && !el.closest('#pane-side'));
    const chain = (el) => { const out = []; for (let n = el.parentElement, i = 0; n && n !== document.body && i < 6; n = n.parentElement, i += 1) out.push((n.tagName.toLowerCase()) + (n.id ? '#' + n.id : '') + (n.getAttribute('role') ? '[role=' + n.getAttribute('role') + ']' : '') + (n.getAttribute('data-testid') ? '[testid=' + n.getAttribute('data-testid') + ']' : '')); return out.join(' < '); };
    return {
      fresh: fresh.slice(0, 40).map(describe),
      boxes: Array.from(document.querySelectorAll('[contenteditable="true"]')).filter((el) => !el.closest('#pane-side') && !el.closest('#side')).map((el) => ({ ...describe(el), fresh: !window.__seen.has(el), inMainFooter: !!el.closest('#main footer'), chain: chain(el) })),
      sendButtons: Array.from(document.querySelectorAll('[aria-label="Send" i], [data-icon*="send" i]')).map((el) => ({ ...describe(el), fresh: !window.__seen.has(el), inMainFooter: !!el.closest('#main footer'), chain: chain(el) })),
      dialogs: document.querySelectorAll('[role="dialog"]').length,
    };
  })()`);
  console.log('--- the document preview ---');
  for (const [key, value] of Object.entries(preview as Record<string, unknown>)) show(key, value);
  await pause(SMALL_PAUSE);
  console.log('[press] Escape, to close the preview without sending');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(2500);
  const after = (await page.evaluate(`({ sendIcons: document.querySelectorAll('[data-icon*="send" i]').length, dialogs: Array.from(document.querySelectorAll('[role="dialog"]')).map((d) => (d.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean).slice(0, 5)), boxes: document.querySelectorAll('#main footer [contenteditable="true"]').length })`)) as Record<string, unknown>;
  show('after Escape', after);
  // A "discard?" question, if one shows, is answered with its discard button.
  const discard = page.locator('[role="dialog"] button, [role="dialog"] [role="button"]').filter({ hasText: /^\s*(discard|yes|ok)\s*$/i }).first();
  if ((await discard.count()) > 0) {
    await pause(SMALL_PAUSE);
    console.log('[press] the dialog\'s discard button');
    await discard.click();
    await page.waitForTimeout(1500);
  }
  // Whether anything of the preview stays in the page once it is closed (a hidden caption box would look like an open preview).
  for (const wait of [0, 3000]) {
    await page.waitForTimeout(wait);
    show(`preview leftovers after ${wait} ms more`, await page.evaluate(`(() => {
      const seen = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const captions = Array.from(document.querySelectorAll('div[role="textbox"][contenteditable="true"][aria-label="Add a caption"]'));
      const sends = Array.from(document.querySelectorAll('[role="button"][aria-label^="Send"]'));
      return { captionInPage: captions.length, captionVisible: captions.filter(seen).length, previewSendInPage: sends.length, previewSendVisible: sends.filter(seen).length, boxVisible: Array.from(document.querySelectorAll('#main footer div[role="textbox"][contenteditable="true"]')).filter(seen).length, dialogs: document.querySelectorAll('[role="dialog"]').length };
    })()`));
  }
}

/**
 * The shape of the last messages of the open chat, for telling a message that went out: for each row, whether it is one of
 * the owner's (`out`) or the other side's, which status icons it shows, and what kinds of thing it holds. Never its text, its
 * time, or its id (only whether the id starts with `true_`, which marks the owner's own messages).
 */
async function rows(page: Page, testNumber: boolean): Promise<void> {
  await page.goto(HOME, { waitUntil: 'domcontentloaded' });
  if (!(await waitLinked(page, 2))) throw new Error('this browser is not linked to WhatsApp; run the login step first');
  // `rows test` reads the chat of the owner's test number (WHATSAPP_TEST_NUMBER), where the tool's own test messages are.
  const test = (process.env.WHATSAPP_TEST_NUMBER ?? '').replace(/\D/g, '');
  if (testNumber && test === '') throw new Error('WHATSAPP_TEST_NUMBER is not set');
  await openChat(page, testNumber ? (test.length === 10 ? `91${test}` : test) : ownDigits());
  await page.waitForTimeout(4000);
  const read = await page.evaluate(`(() => {
    const main = document.querySelector('#main');
    if (!main) return { mainOpen: false };
    const withId = Array.from(main.querySelectorAll('[role="row"]'));
    const rowsOf = (els) => els.slice(-4).map((el) => ({
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role'),
      own: (el.getAttribute('data-id') || '').startsWith('true_'),
      idParts: (el.getAttribute('data-id') || '').split('_').length,
      classHints: (typeof el.className === 'string' ? el.className : '').split(/\\s+/).filter((c) => /message|focusable|in$|out$/.test(c)).slice(0, 6),
      inOut: el.querySelector('.message-out') ? 'out' : el.querySelector('.message-in') ? 'in' : (el.classList.contains('message-out') ? 'out' : el.classList.contains('message-in') ? 'in' : null),
      icons: Array.from(new Set(Array.from(el.querySelectorAll('[data-icon]')).map((i) => i.getAttribute('data-icon')))),
      iconLabels: Array.from(new Set(Array.from(el.querySelectorAll('[data-icon][aria-label], span[aria-label]')).map((i) => i.getAttribute('aria-label')).filter((l) => l && l.length < 24 && !/\\d/.test(l)))).slice(0, 6),
      hasText: !!el.querySelector('.copyable-text, [data-pre-plain-text], .selectable-text'),
      hasDocument: !!el.querySelector('[data-testid*="document" i], [data-icon*="document" i], [title^="Download" i]'),
      testIds: Array.from(new Set(Array.from(el.querySelectorAll('[data-testid]')).map((i) => i.getAttribute('data-testid')))).slice(0, 12),
    }));
    return {
      mainOpen: true,
      withDataId: withId.length,
      rows: rowsOf(withId),
      roleRows: main.querySelectorAll('[role="row"]').length,
      messageOut: main.querySelectorAll('.message-out').length,
      messageIn: main.querySelectorAll('.message-in').length,
      application: Array.from(main.querySelectorAll('[role="application"]')).map((el) => ({ label: (el.getAttribute('aria-label') || '').replace(/[^A-Za-z ]/g, '').slice(0, 30), testid: el.getAttribute('data-testid') })),
      statusIcons: Array.from(new Set(Array.from(main.querySelectorAll('[data-icon^="msg-"]')).map((i) => i.getAttribute('data-icon')))),
    };
  })()`);
  console.log('--- the last messages of the chat (shape only) ---');
  for (const [key, value] of Object.entries(read as Record<string, unknown>)) show(key, value);
}

async function invalid(page: Page): Promise<void> {
  await page.goto(HOME, { waitUntil: 'domcontentloaded' });
  if (!(await waitLinked(page, 2))) throw new Error('this browser is not linked to WhatsApp; run the login step first');
  // No phone has this number: a country code and ten zeros.
  await openChat(page, '910000000000');
  console.log('--- a number that cannot exist ---');
  const read = await page.evaluate(FOOTER);
  for (const [key, value] of Object.entries(read as Record<string, unknown>)) show(key, value);
}

const [name, arg] = process.argv.slice(2);
if (!name || !['login', 'chat', 'rows', 'invalid'].includes(name)) {
  console.error('Usage: npm run spike:whatsapp -- login [minutes] | chat | rows | invalid');
  process.exit(2);
}
const { context, page } = await launchNaukri({ userDataDir: PROFILE_DIR, headless: false });
context.setDefaultTimeout(30000);
try {
  if (name === 'login') await login(page, Number(arg ?? '10'));
  else if (name === 'chat') await chat(page);
  else if (name === 'rows') await rows(page, arg === 'test');
  else await invalid(page);
} catch (err) {
  console.error(`error: ${safe(err instanceof Error ? err.message : String(err))}`);
  process.exitCode = 1;
} finally {
  await context.close();
}
