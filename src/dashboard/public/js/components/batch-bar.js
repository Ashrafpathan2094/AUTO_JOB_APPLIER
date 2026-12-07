// The batch bar: shown at the bottom of the content sheet while rows are selected (a Selection, see selection.js). It says how many
// are selected, offers "Select all N that match" when the whole page is selected and more rows match, holds the page's actions,
// and has Clear. An action that cannot be undone by its own opposite, or that touches more than 50 rows, asks once before it
// runs. Its result is one toast: how many changed, how many were passed over and the commonest reasons. One bar acts at a time: a
// selection made in another bar on the page is cleared when this one gets rows.
//
// An action is `{ key, label, iconName, kind, run(rows, value), ... }`:
//   kind 'button' (the default): a button.
//   kind 'menu': a button that opens `choices(rows)`, a list of `{ value, label, note }`; `run` gets the one chosen as `value`.
//   kind 'input': a button that opens a small field, `input: { type: 'text' | 'date', label, maxLength, submit }`; `run` gets the text.
// `run` answers `{ changed, passedOver: [{ why }] }`, or `{ message }` for an action that changes nothing (Copy, Export selected).
// Other keys: `undoable: false` (asks first), `confirm(rows, value)` (the words of that question), `hold()` (a reason the action
// waits, or null), `show()` (false hides it), `keepSelection` (the rows stay selected after it, as for Copy), `title`.

import { el, icon, isTypingTarget } from '../dom.js';
import { number, plural } from '../format.js';
import { button } from './controls.js';
import { closePopover, openPopover } from './popover.js';
import { toast } from './toast.js';

/** More rows than this ask for a confirmation, whatever the action. */
export const CONFIRM_OVER = 50;
/** The most rows "Select all that match" selects (the page reads every id up to this many). */
export const MAX_MATCHING = 2000;

let active = null;

/** The reasons rows were passed over, commonest first, as lines of a toast. */
function reasonLines(passedOver) {
  const byWhy = new Map();
  for (const { why } of passedOver) byWhy.set(why, (byWhy.get(why) ?? 0) + 1);
  const ranked = [...byWhy].sort((a, b) => b[1] - a[1]);
  const lines = ranked.slice(0, 3).map(([why, count]) => `${number(count)} passed over: ${why}`);
  const rest = ranked.slice(3).reduce((sum, [, count]) => sum + count, 0);
  if (rest > 0) lines.push(`${number(rest)} more passed over for other reasons`);
  return lines;
}

/**
 * Makes the bar and puts it at the end of `host` (the content sheet), where it sticks to the bottom of what is on screen. Options:
 * `selection`, `signal` (the page's: it removes the bar), `noun` and `nouns`, `actions`, `pageKeys()` (the keys of the rows on the
 * page), `matching: { total(), readAll() }` (`readAll` answers every row the filters match, up to MAX_MATCHING, and `getKey` names a
 * row), `onDone()` (reads the page again after an action ran), and `returnFocus()` (where keyboard focus goes when the bar goes).
 * Returns `{ root, refresh, clear }`; `refresh()` draws it again, for an action's `hold` or `show` that changed.
 */
export function createBatchBar({ selection, signal, host, noun, nouns, actions, pageKeys, matching, getKey, onDone, returnFocus, label = 'Batch actions' }) {
  let busy = false;
  let reading = false;
  const buttons = new Map();

  const count = el('span', { class: 'batch-bar__count', 'aria-live': 'polite' });
  const allButton = button({
    text: 'Select all',
    small: true,
    variant: 'ghost',
    onClick: () => void selectAllMatching(),
  });
  allButton.hidden = true;
  const actionHost = el('div', { class: 'batch-bar__actions', role: 'group', 'aria-label': label });
  const clearButton = button({ text: 'Clear', iconName: 'close', small: true, variant: 'ghost', title: 'Clear the selection (Esc)', onClick: () => clear() });
  const root = el('div', { class: 'batch-bar', role: 'region', 'aria-label': label, hidden: true }, [
    el('div', { class: 'batch-bar__lead' }, [count, allButton]),
    actionHost,
    clearButton,
  ]);

  function clear() {
    selection.clear();
  }

  function render() {
    const picked = selection.size;
    const wasHidden = root.hidden;
    if (picked > 0 && active !== null && active !== handle) active.clear();
    if (picked > 0) active = handle;
    else if (active === handle) active = null;
    const hadFocus = root.contains(document.activeElement);
    root.hidden = picked === 0;
    root.toggleAttribute('aria-busy', busy);
    if (picked === 0) {
      count.textContent = '';
      if (hadFocus && !wasHidden) returnFocus?.();
      return;
    }
    count.textContent = `${number(picked)} selected`;
    const keys = pageKeys?.() ?? [];
    const total = matching?.total() ?? 0;
    const wholePage = keys.length > 0 && keys.every((key) => selection.has(key));
    allButton.hidden = !(matching && wholePage && total > selection.size);
    allButton.querySelector('span').textContent = reading ? 'Reading…' : `Select all ${number(total)} that match`;
    allButton.disabled = reading || busy;
    for (const action of actions) {
      const control = buttons.get(action.key);
      const shown = action.show?.() ?? true;
      control.hidden = !shown;
      const hold = action.hold?.() ?? null;
      control.disabled = busy || hold !== null;
      control.title = hold ?? action.title ?? '';
    }
    clearButton.disabled = busy;
  }

  async function selectAllMatching() {
    if (reading || !matching) return;
    reading = true;
    render();
    try {
      const rows = await matching.readAll();
      const total = matching.total();
      const taken = rows.slice(0, MAX_MATCHING);
      selection.set(taken.map((row) => [getKey(row), row]));
      if (total > taken.length) {
        toast({ tone: 'warn', title: 'Selected the first ' + number(taken.length), message: `${number(total)} rows match; ${number(MAX_MATCHING)} is the most one batch takes. Narrow the filters to reach the rest.` });
      }
    } catch (error) {
      if (!signal.aborted) toast({ tone: 'danger', title: 'Could not read the rows', message: error.message });
    } finally {
      reading = false;
      render();
    }
  }

  function report(action, rows, outcome) {
    if (outcome && typeof outcome.message === 'string' && outcome.changed === undefined) {
      toast({ tone: 'ok', title: action.label, message: outcome.message });
      return;
    }
    const changed = outcome?.changed ?? 0;
    const passed = outcome?.passedOver ?? [];
    toast({
      tone: changed > 0 ? (passed.length > 0 ? 'warn' : 'ok') : 'info',
      title: action.label,
      message: changed > 0 ? `${plural(changed, noun, nouns)} changed.` : `Nothing changed in the ${plural(rows.length, noun, nouns)} selected.`,
      lines: reasonLines(passed),
    });
  }

  async function execute(action, value) {
    if (busy) return;
    const rows = selection.rows();
    if (rows.length === 0) return;
    const hold = action.hold?.() ?? null;
    if (hold !== null) {
      toast.info(hold);
      return;
    }
    if (action.undoable === false || rows.length > CONFIRM_OVER) {
      const said = action.confirm?.(rows, value);
      const text = said ?? `${action.label}: ${plural(rows.length, noun, nouns)}?${action.undoable === false ? '\n\nThis cannot be undone with a button of its own.' : ''}`;
      if (!window.confirm(text)) return;
    }
    busy = true;
    render();
    let outcome;
    try {
      outcome = await action.run(rows, value);
    } catch (error) {
      busy = false;
      render();
      if (!signal.aborted) toast({ tone: 'danger', title: 'That did not work', message: error.message });
      return;
    }
    busy = false;
    if (signal.aborted) return;
    report(action, rows, outcome);
    if (action.keepSelection) render();
    else selection.clear();
    await onDone?.();
  }

  function menuContent(action, anchor) {
    const choices = action.choices(selection.rows());
    const choose = (value) => {
      closePopover();
      anchor.focus({ preventScroll: true });
      void execute(action, value);
    };
    const arrows = (event) => {
      const keys = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' };
      if (!(event.key in keys) || event.ctrlKey || event.metaKey || event.altKey) return;
      const items = [...event.currentTarget.querySelectorAll('.menu-item:not(:disabled)')];
      if (items.length === 0) return;
      event.preventDefault();
      const step = keys[event.key];
      const at = items.indexOf(document.activeElement);
      items[step === 'first' ? 0 : step === 'last' ? items.length - 1 : (at + step + items.length) % items.length].focus();
    };
    return el('div', { class: 'popover__body', role: 'group', 'aria-label': action.label, on: { keydown: arrows } }, [
      el('p', { class: 'menu__label', text: action.menuLabel ?? action.label }),
      choices.length === 0
        ? el('p', { class: 'option-empty', text: action.emptyText ?? 'Nothing to choose.' })
        : choices.map((choice) =>
            el('button', { type: 'button', class: 'menu-item', on: { click: () => choose(choice.value) } }, [
              el('span', { class: 'menu-item__gap' }),
              el('span', { text: choice.label }),
              choice.note ? el('span', { class: 'menu-item__note', text: choice.note }) : null,
            ]),
          ),
    ]);
  }

  function inputContent(action, anchor) {
    const spec = action.input;
    const field = el('input', { type: spec.type ?? 'text', class: 'input', 'aria-label': spec.label, maxlength: spec.maxLength ? String(spec.maxLength) : undefined, placeholder: spec.placeholder, autocomplete: 'off' });
    const submit = () => {
      const value = field.value.trim();
      if (value === '') {
        field.focus();
        return;
      }
      closePopover();
      anchor.focus({ preventScroll: true });
      void execute(action, value);
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      }
    });
    return el('div', { class: 'popover__body batch-input' }, [
      el('label', { class: 'menu__label', text: spec.label }),
      field,
      el('div', { class: 'batch-input__row' }, [button({ text: spec.submit ?? 'Apply', small: true, variant: 'primary', onClick: submit })]),
    ]);
  }

  for (const action of actions) {
    const kind = action.kind ?? 'button';
    const control = button({ text: action.label, iconName: action.iconName, small: true, title: action.title });
    if (kind === 'menu' || kind === 'input') {
      control.append(icon('chevron', { className: 'batch-bar__caret' }));
      control.setAttribute('aria-haspopup', 'dialog');
      control.setAttribute('aria-expanded', 'false');
      control.addEventListener('click', () => {
        if (busy) return;
        const hold = action.hold?.() ?? null;
        if (hold !== null) {
          toast.info(hold);
          return;
        }
        openPopover(control, kind === 'menu' ? menuContent(action, control) : inputContent(action, control), { label: action.label, className: kind === 'input' ? 'popover--batch' : undefined });
      });
    } else {
      control.addEventListener('click', () => void execute(action));
    }
    buttons.set(action.key, control);
    actionHost.append(control);
  }

  const handle = { root, refresh: render, clear };

  const unsubscribe = selection.subscribe(render);
  // Escape clears the selection, unless it is closing something else (a menu, the detail panel) or ending a search box.
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || selection.size === 0 || busy) return;
      const box = event.target instanceof HTMLInputElement && event.target.type === 'checkbox';
      if ((isTypingTarget(event.target) && !box) || document.querySelector('.popover, .panel')) return;
      event.preventDefault();
      clear();
    },
    { signal },
  );
  host.append(root);
  signal.addEventListener(
    'abort',
    () => {
      unsubscribe();
      closePopover();
      root.remove();
      if (active === handle) active = null;
    },
    { once: true },
  );
  render();
  return handle;
}
