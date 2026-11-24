// The Emails panel's Template part: the owner's template (EMAIL_TEMPLATE_PATH), whether Write emails can use it, and a box to
// write it in, with Save and Cancel. Save writes the file the setting names, the same file the owner can still edit by hand, and
// the server keeps the file it replaces as <file>.previous. The text is the owner's own writing: it goes to this computer's own
// server and nowhere else, and is never put in the console (spellcheck is off, so no browser spelling service reads it either).

import { api, createLoader } from '../api.js';
import { button } from '../components/controls.js';
import { toast } from '../components/toast.js';
import { el, uid } from '../dom.js';
import { number, plural } from '../format.js';
import { resolveHash } from '../router.js';

/** The longest template the server saves (template.ts MAX_TEMPLATE_FILE_CHARS), counted as it counts them: a string's length. */
const MAX_CHARS = 10000;
const CANCEL_QUESTION = 'Discard your changes to the template?\n\nIt stays as it was last saved.';
const LEAVE_QUESTION = 'Leave the Emails page?\n\nYour changes to the template are not saved.';
const EXAMPLE_QUESTION = 'Put the example in the box, in place of what is in it now?';
const LOAD_QUESTION = 'Load the template file again?\n\nYour changes in the box are lost.';
/** The state shown with no template file: the page's own buttons make one, so the file's copying instructions are not shown. */
const NO_FILE = 'No template yet: press Edit template, then Start from the example.';

/** A server's sentence as a sentence of the page: a capital first, a full stop last. */
function sentence(text) {
  const words = String(text).trim();
  if (words === '') return '';
  const capital = words.charAt(0).toUpperCase() + words.slice(1);
  return /[.?!]$/.test(capital) ? capital : capital + '.';
}

/** Why a request failed, in the server's own words when it gave them (a 500 carries them too, which api.js does not show). */
function failureOf(error) {
  return typeof error?.data?.error === 'string' ? error.data.error : error.message;
}

/**
 * Mounts the Template part into `root`. `onSaved()` is called after each Save, so the panel reads its Template line again.
 * Returns `reload()`, for the panel to call when a Write emails ends: the part reads the template's state again, and leaves the
 * box as it is.
 */
export function mountTemplate(root, ctx, { onSaved } = {}) {
  const { signal } = ctx;
  const loader = createLoader(signal);
  /** The template as the server last gave it: `{ path, exists, text, example, ok, problem }`, null before the first read. */
  let info = null;
  /** The text in the box as it is saved: what the box was opened with, or what was saved from it since. */
  let saved = '';
  /**
   * The file's text as the box last had it from the server or saved it (null: there was no file). A Save sends it, so the
   * server refuses to replace a file changed since (edited by hand, or saved from another tab).
   */
  let opened = null;
  /** A Save was refused as the file changed since: the next Save, or Save anyway, replaces it; Load it again reads it. */
  let conflicted = false;
  let opening = false;
  let saving = false;

  const title = el('h3', { id: uid('template-title'), class: 'template__title', text: 'Your template' });
  const path = el('p', { class: 'template__path' });
  const state = el('p', { class: 'template__state' });
  const editButton = button({ text: 'Edit template', small: true, className: 'template__edit', onClick: () => (form.hidden ? void openBox() : cancel()) });
  const count = el('p', { id: uid('template-count'), class: 'hint template__count' });
  const box = el('textarea', {
    id: uid('template-box'),
    class: 'input template__box',
    rows: '16',
    maxlength: String(MAX_CHARS),
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-describedby': count.id,
  });
  const saveButton = button({ text: 'Save', variant: 'primary', small: true, type: 'submit' });
  const cancelButton = button({ text: 'Cancel', small: true, onClick: () => cancel() });
  const exampleButton = button({ text: 'Start from the example', small: true, onClick: () => startFromExample() });
  const note = el('p', { class: 'template__note', 'aria-live': 'polite' });
  const loadButton = button({ text: 'Load it again', small: true, onClick: () => void loadAgain() });
  const overwriteButton = button({ text: 'Save anyway', small: true, onClick: () => void save({ overwrite: true }) });
  const conflict = el('div', { class: 'template__actions template__conflict', hidden: true }, [loadButton, overwriteButton]);
  const form = el(
    'form',
    {
      id: uid('template-form'),
      class: 'template__form',
      'aria-labelledby': title.id,
      hidden: true,
      novalidate: true,
      on: {
        submit: (event) => {
          event.preventDefault();
          void save();
        },
        keydown: (event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          cancel();
        },
      },
    },
    [
      el('label', { class: 'field__label', for: box.id, text: 'Template text' }),
      box,
      count,
      el('div', { class: 'template__actions' }, [saveButton, cancelButton, exampleButton, note]),
      conflict,
    ],
  );
  editButton.setAttribute('aria-controls', form.id);
  editButton.setAttribute('aria-expanded', 'false');

  root.setAttribute('aria-labelledby', title.id);
  root.replaceChildren(title, path, state, editButton, form);

  /** True while the box is open and holds something other than the template as it is saved. */
  const unsaved = () => !form.hidden && box.value !== saved;

  function renderState() {
    if (info === null) return;
    path.replaceChildren(el('span', { class: 'muted', text: 'File: ' }), el('code', { text: info.path }));
    state.className = ['template__state', info.ok ? 'outreach__ok' : 'outreach__todo'].join(' ');
    const words = info.ok ? 'Ready' : info.exists === false ? NO_FILE : sentence(info.problem);
    state.replaceChildren(el('span', { class: 'outreach__mark', 'aria-hidden': 'true', text: info.ok ? '✓' : '!' }), el('span', { text: words }));
  }

  /** The note and the two buttons of a Save refused because the file changed since: shown, or put away. */
  function showConflict(shown) {
    conflicted = shown;
    conflict.hidden = !shown;
  }

  function clearNote() {
    note.textContent = '';
    note.classList.remove('template__note--error');
  }

  /** The count of characters left, and Save: held while the box is as saved, while it is too long, and while a Save goes. */
  function renderBox() {
    const left = MAX_CHARS - box.value.length;
    count.textContent =
      left >= 0 ? `${plural(left, 'character', 'characters')} left of ${number(MAX_CHARS)}.` : `${plural(-left, 'character', 'characters')} over ${number(MAX_CHARS)}: shorten it to save.`;
    count.classList.toggle('template__count--over', left < 0);
    const changed = box.value !== saved;
    saveButton.disabled = saving || !changed || left < 0;
    saveButton.lastElementChild.textContent = saving ? 'Saving…' : 'Save';
    if (!changed) saveButton.title = 'Nothing to save: the box holds the template as it is saved';
    else if (left < 0) saveButton.title = `The template may have at most ${number(MAX_CHARS)} characters`;
    else saveButton.removeAttribute('title');
    cancelButton.disabled = saving;
    overwriteButton.disabled = saving || left < 0;
    loadButton.disabled = saving;
  }

  function close() {
    form.hidden = true;
    editButton.setAttribute('aria-expanded', 'false');
    editButton.focus();
  }

  /**
   * Reads the template from the server and puts it in the box, with the box as saved and the text it opened with: what the server
   * reads now, so a template edited by hand while the page was open is what it holds. True when it was read.
   */
  async function fillBox() {
    if (opening) return false;
    opening = true;
    editButton.disabled = true;
    loadButton.disabled = true;
    loader.cancel();
    try {
      info = await api.get('/api/emails/template', undefined, { signal });
      renderState();
      // The box keeps its own line breaks (a file's CRLF reads as LF): what it is saved as is what it holds once filled. The
      // server compares the text it opened with the file with line endings set aside too.
      box.value = info.text ?? '';
      saved = box.value;
      opened = info.text === null ? null : box.value;
      exampleButton.hidden = info.text !== null || info.example === null;
      clearNote();
      showConflict(false);
      renderBox();
      return true;
    } catch (error) {
      if (!signal.aborted) toast({ tone: 'danger', title: 'Could not read the template', message: error.message });
      return false;
    } finally {
      opening = false;
      editButton.disabled = false;
      loadButton.disabled = false;
    }
  }

  async function openBox() {
    if (!(await fillBox())) return;
    form.hidden = false;
    editButton.setAttribute('aria-expanded', 'true');
    box.setSelectionRange(0, 0);
    box.focus();
    box.scrollTop = 0;
  }

  // Load it again, after a Save refused because the file changed: the file's text in the box, in place of the changes there,
  // after asking.
  async function loadAgain() {
    if (saving) return;
    if (unsaved() && !window.confirm(LOAD_QUESTION)) return;
    if (!(await fillBox())) return;
    box.setSelectionRange(0, 0);
    box.focus();
    box.scrollTop = 0;
  }

  // Cancel, Escape, and Edit template while the box is open: the box goes back to the template as saved, and closes. With
  // changes not saved, it asks first.
  function cancel() {
    if (saving) return;
    if (unsaved() && !window.confirm(CANCEL_QUESTION)) return;
    box.value = saved;
    clearNote();
    showConflict(false);
    close();
  }

  // Nothing is saved until Save: the example has parts in square brackets, so it cannot be used until they are rewritten.
  function startFromExample() {
    if (info?.example === null || info?.example === undefined) return;
    if (box.value.trim() !== '' && box.value !== info.example && !window.confirm(EXAMPLE_QUESTION)) return;
    box.value = info.example;
    renderBox();
    box.setSelectionRange(0, 0);
    box.focus();
    box.scrollTop = 0;
  }

  // Save is held while the box is as saved: the server keeps the file it replaces as .previous, so a second Save with no change
  // would replace the older version with this one. A text that cannot be used yet is saved all the same, and the note says why.
  // The text the box opened with goes too, so a file changed since is not replaced unseen: the server refuses (409), and the note
  // gives its words, with Load it again and Save anyway. After that, Save (or Save anyway) replaces the file. An opened text
  // over the limit (a file made longer by hand) cannot be sent; that Save replaces the file as one with no `opened` does.
  async function save({ overwrite = false } = {}) {
    if (saving || box.value.length > MAX_CHARS) return;
    if (!overwrite && saveButton.disabled) return;
    const text = box.value;
    const body = { text };
    if (!overwrite && !conflicted && (opened === null || opened.length <= MAX_CHARS)) body.opened = opened;
    saving = true;
    loader.cancel();
    clearNote();
    renderBox();
    try {
      const answer = await api.post('/api/emails/template', body, { signal });
      saved = text;
      opened = text;
      showConflict(false);
      info = { ...info, exists: true, ok: answer.ok, problem: answer.problem };
      exampleButton.hidden = true;
      renderState();
      note.textContent = answer.ok ? 'Saved. Your template is ready.' : `Saved, but it cannot be used yet: ${answer.problem}.`;
      onSaved?.();
    } catch (error) {
      if (signal.aborted) return;
      if (error?.status === 409) showConflict(true);
      note.classList.add('template__note--error');
      note.textContent = `Not saved. ${sentence(failureOf(error))}`;
    } finally {
      saving = false;
      renderBox();
      // Save was held while it went, which drops the focus: it goes back to the box.
      if (!signal.aborted && !form.hidden && (document.activeElement === null || document.activeElement === document.body)) box.focus();
    }
  }

  box.addEventListener('input', () => {
    // A note about the last Save no longer speaks for what the box holds; one saying the file changed still does, with its buttons.
    if (note.textContent !== '' && !conflicted) clearNote();
    renderBox();
  });

  // Leaving the page with changes not saved asks first: closing or reloading the tab (the browser asks, in its own words), and
  // going to another page of the dashboard. The router follows the address's hash and drops this page as soon as it changes,
  // so the question comes before that, in the browser's navigate event (the Navigation API), which can call the move off. A
  // move it cannot call off (Back pressed before anything on the page was clicked) goes ahead.
  window.addEventListener(
    'beforeunload',
    (event) => {
      if (!unsaved()) return;
      event.preventDefault();
      event.returnValue = '';
    },
    { signal },
  );
  window.navigation?.addEventListener(
    'navigate',
    (event) => {
      if (!unsaved() || !event.cancelable) return;
      const to = new URL(event.destination.url);
      // Another document (a reload, say) is beforeunload's; another address of this page leaves nothing.
      if (to.origin !== window.location.origin || to.pathname !== window.location.pathname) return;
      if (resolveHash(to.hash).name === ctx.route.name) return;
      if (!window.confirm(LEAVE_QUESTION)) event.preventDefault();
    },
    { signal },
  );

  /** Reads the template's state again; the box is left as it is, since what is in it is the owner's until Save or Cancel. */
  async function reload() {
    if (opening || saving) return;
    try {
      const result = await loader.run((requestSignal) => api.get('/api/emails/template', undefined, { signal: requestSignal }));
      if (result === null) return;
      info = result.value;
      renderState();
    } catch (error) {
      if (signal.aborted) return;
      state.className = 'template__state outreach__todo';
      state.replaceChildren(el('span', { class: 'outreach__mark', 'aria-hidden': 'true', text: '!' }), el('span', { text: 'Could not read the template: ' + error.message }));
    }
  }

  void reload();

  return { reload };
}
