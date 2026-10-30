// The Notes tab: the owner's own stage, follow-up date, star, tags, and note for one application. Each change is saved as it is
// made (the note when the box loses focus or on Ctrl+Enter) and a toast says so. A change that fails is undone on screen.

import { el, icon, uid } from '../dom.js';
import { formatDay, relativeDay } from '../format.js';
import { stageLabel } from './chip.js';
import { selectControl } from './controls.js';
import { toast } from './toast.js';

const STAGES = ['applied', 'viewed', 'shortlisted', 'interview', 'offer', 'rejected', 'withdrawn'];
const MAX_TAGS = 12;
const MAX_TAG_CHARS = 32;
const MAX_NOTE_CHARS = 4000;

const EMPTY = { stage: null, note: null, tags: [], followUpAt: null, starred: false };

/**
 * `save(patch)` saves a change to the annotation and resolves once it is stored (it rejects with an Error whose message can be
 * shown). Returns `{ node, sync(detail) }`: `sync` brings the controls up to date after the annotation changed elsewhere.
 */
export function notesSection(detail, { save }) {
  let annotation = { ...EMPTY, ...(detail.row.annotation ?? {}) };
  let derived = detail.row.stage;

  const fail = (error) => toast.error(error instanceof Error ? error.message : 'The change could not be saved.');

  // Stage
  const stage = selectControl({
    label: 'Stage',
    options: [{ value: '', label: 'Automatic (from Naukri)' }, ...STAGES.map((value) => ({ value, label: stageLabel(value) }))],
    value: annotation.stage ?? '',
    onChange: async (value) => {
      try {
        await save({ stage: value === '' ? null : value });
        annotation.stage = value === '' ? null : value;
        toast.ok(value === '' ? 'Stage is automatic again.' : `Stage set to ${stageLabel(value)}.`);
      } catch (error) {
        stageSelect.value = annotation.stage ?? '';
        fail(error);
      }
      renderStageHint();
    },
  });
  const stageSelect = stage.querySelector('select');
  const stageHint = el('p', { class: 'hint' });
  const renderStageHint = () => {
    stageHint.textContent = annotation.stage === null ? `Worked out from Naukri: ${stageLabel(derived)}.` : 'Set by you. Choose Automatic to follow Naukri again.';
  };
  renderStageHint();

  // Follow-up date
  const dueId = uid('follow-up');
  const due = el('input', { type: 'date', class: 'input', id: dueId, value: annotation.followUpAt ?? '' });
  const dueHint = el('p', { class: 'hint' });
  const renderDueHint = () => {
    dueHint.textContent = annotation.followUpAt ? `Follow up ${relativeDay(annotation.followUpAt)} (${formatDay(annotation.followUpAt)}).` : 'No follow-up is planned.';
  };
  renderDueHint();
  due.addEventListener('change', async () => {
    const value = due.value === '' ? null : due.value;
    try {
      await save({ followUpAt: value });
      annotation.followUpAt = value;
      toast.ok(value ? `Follow-up set for ${formatDay(value)}.` : 'Follow-up cleared.');
    } catch (error) {
      due.value = annotation.followUpAt ?? '';
      fail(error);
    }
    renderDueHint();
  });

  // Star
  const star = el('button', { type: 'button', class: 'btn', 'aria-pressed': String(annotation.starred) }, [icon('star'), el('span', { text: 'Star' })]);
  const renderStar = () => {
    star.setAttribute('aria-pressed', String(annotation.starred));
    star.querySelector('span').textContent = annotation.starred ? 'Starred' : 'Star';
    star.querySelector('.icon').style.fill = annotation.starred ? 'currentColor' : 'none';
  };
  renderStar();
  star.addEventListener('click', async () => {
    const next = !annotation.starred;
    try {
      await save({ starred: next });
      annotation.starred = next;
      toast.ok(next ? 'Starred.' : 'Star removed.');
    } catch (error) {
      fail(error);
    }
    renderStar();
  });

  // Tags: Enter or a comma adds one, Backspace on an empty box removes the last, the x on a tag removes it.
  const tagInput = el('input', { type: 'text', id: uid('tag'), maxlength: String(MAX_TAG_CHARS), placeholder: 'Add a tag and press Enter', 'aria-label': 'Add a tag', autocomplete: 'off' });
  const tagBox = el('div', { class: 'tags-input' }, tagInput);
  const renderTags = () => {
    for (const chip of tagBox.querySelectorAll('.tag-chip')) chip.remove();
    for (const tag of annotation.tags) {
      const remove = el(
        'button',
        {
          type: 'button',
          'aria-label': `Remove tag ${tag}`,
          on: {
            click: () => {
              void changeTags(annotation.tags.filter((other) => other !== tag));
              tagInput.focus();
            },
          },
        },
        icon('close'),
      );
      tagBox.insertBefore(el('span', { class: 'tag-chip' }, [el('span', { text: tag }), remove]), tagInput);
    }
  };
  async function changeTags(next) {
    const before = annotation.tags;
    annotation.tags = next;
    renderTags();
    try {
      await save({ tags: next.length > 0 ? next : null });
      toast.ok('Tags saved.');
    } catch (error) {
      annotation.tags = before;
      renderTags();
      fail(error);
    }
  }
  function addTag() {
    const tag = tagInput.value.replace(/[,\s]+/g, ' ').trim().slice(0, MAX_TAG_CHARS);
    tagInput.value = '';
    if (tag === '' || annotation.tags.some((other) => other.toLowerCase() === tag.toLowerCase())) return;
    if (annotation.tags.length >= MAX_TAGS) {
      toast.warn(`An application can have at most ${MAX_TAGS} tags.`);
      return;
    }
    void changeTags([...annotation.tags, tag]);
  }
  tagInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addTag();
    } else if (event.key === 'Backspace' && tagInput.value === '' && annotation.tags.length > 0) {
      void changeTags(annotation.tags.slice(0, -1));
    }
  });
  tagInput.addEventListener('blur', () => {
    if (tagInput.value.trim() !== '') addTag();
  });
  renderTags();

  // Note: saved when the box loses focus, or on Ctrl+Enter.
  const noteId = uid('note');
  const note = el('textarea', { class: 'input', id: noteId, rows: '6', maxlength: String(MAX_NOTE_CHARS), placeholder: 'Anything worth remembering about this application' });
  note.value = annotation.note ?? '';
  let savedNote = note.value.trim();
  async function commitNote() {
    const value = note.value.trim();
    if (value === savedNote) return;
    try {
      await save({ note: value === '' ? null : value });
      savedNote = value;
      annotation.note = value === '' ? null : value;
      toast.ok(value === '' ? 'Note cleared.' : 'Note saved.');
    } catch (error) {
      fail(error);
    }
  }
  note.addEventListener('blur', commitNote);
  note.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void commitNote();
    }
  });

  const field = (label, control, hint, id) => el('div', { class: 'field' }, [el('label', { class: 'field__label', for: id, text: label }), control, hint ?? null]);
  const node = el('div', { class: 'form' }, [
    el('div', { class: 'form__row' }, [
      field('Stage', stage, stageHint, stageSelect.id || (stageSelect.id = uid('stage'))),
      field('Follow-up date', due, dueHint, dueId),
    ]),
    el('div', {}, star),
    el('div', { class: 'field' }, [el('label', { class: 'field__label', for: tagInput.id, text: 'Tags' }), tagBox, el('p', { class: 'hint', text: `Up to ${MAX_TAGS} tags of ${MAX_TAG_CHARS} characters.` })]),
    field('Note', note, el('p', { class: 'hint', text: 'Saved when you click away, or press Ctrl+Enter.' }), noteId),
  ]);

  return {
    node,
    /** Brings the controls up to date with a detail that was fetched again, leaving alone any control being typed in. */
    sync(next) {
      annotation = { ...EMPTY, ...(next.row.annotation ?? {}) };
      derived = next.row.stage;
      if (document.activeElement !== stageSelect) stageSelect.value = annotation.stage ?? '';
      if (document.activeElement !== due) due.value = annotation.followUpAt ?? '';
      if (document.activeElement !== tagInput) renderTags();
      renderStageHint();
      renderDueHint();
      renderStar();
    },
  };
}
