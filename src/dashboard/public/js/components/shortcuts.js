// Keyboard shortcuts: g and then a letter goes to a page, ? lists them, Escape closes the list. Nothing here fires while a key is
// typed into a field, with Ctrl, Alt or Meta held, or while the detail panel is open. The palette's keys (Ctrl K, and / on a page
// without a search box of its own) are palette.js's.

import { el, isTypingTarget } from '../dom.js';
import { closePopover, togglePopover } from './popover.js';
import { PALETTE_KEY } from './shell.js';

/** g and then the letter: the page each goes to. The palette shows them beside its pages. */
export const GO = [
  ['o', '/overview', 'Overview'],
  ['a', '/applications', 'Applications'],
  ['s', '/skipped', 'Skipped'],
  ['p', '/pipeline', 'Pipeline'],
  ['c', '/companies', 'Companies'],
  ['n', '/answers', 'Answers'],
  ['r', '/runs', 'Runs'],
  ['v', '/visibility', 'Visibility'],
  ['h', '/health', 'Health'],
];

const OTHERS = [
  {
    title: 'Anywhere',
    rows: [
      [[PALETTE_KEY], 'Search or jump to'],
      [['/'], "The page's own search box, or search or jump to"],
      [['?'], 'Show this list'],
      [['Esc'], 'Close the panel, a menu, or this list'],
    ],
  },
  { title: 'In a table or on the board', rows: [
      [['j'], 'Next row or card'],
      [['k'], 'Previous row or card'],
      [['Enter'], 'Open the row or card'],
      [['x'], 'Select or unselect the row or card'],
      [['Shift+click'], 'Select the rows between this box and the last one clicked'],
      [['Esc'], 'Clear the selection'],
    ],
  },
];

const PENDING_MS = 1500;

const keys = (list) => el('span', { class: 'shortcuts__keys' }, list.flatMap((key, index) => (index === 0 ? [el('kbd', { text: key })] : [' then ', el('kbd', { text: key })])));
const row = (list, text) => el('div', { class: 'shortcuts__row' }, [el('dt', {}, keys(list)), el('dd', { text })]);
const group = (title, rows) => el('section', { class: 'shortcuts__group' }, [el('h3', { class: 'shortcuts__heading', text: title }), el('dl', { class: 'shortcuts__list' }, rows)]);

function listContent() {
  return el('div', { class: 'popover__body shortcuts' }, [
    group('Go to a page', GO.map(([letter, , name]) => row(['g', letter], name))),
    ...OTHERS.map((section) => group(section.title, section.rows.map(([list, text]) => row(list, text)))),
  ]);
}

/** Installs the shortcuts. `shell.shortcutsButton` is the control the list opens from. */
export function installShortcuts({ router, shell }) {
  const anchor = shell.shortcutsButton;
  const hint = el('div', { class: 'shortcut-hint', 'aria-hidden': 'true', hidden: true }, [el('kbd', { text: 'g' }), el('span', { text: GO.map(([letter, , name]) => letter + ' ' + name.toLowerCase()).join('  \xb7  ') })]);
  document.body.append(hint);
  let pending = 0;

  const cancel = () => {
    window.clearTimeout(pending);
    pending = 0;
    hint.hidden = true;
  };
  const toggleList = () => togglePopover(anchor, listContent, { label: 'Keyboard shortcuts', align: 'start', className: 'popover--shortcuts' });
  anchor.addEventListener('click', toggleList);

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTypingTarget(event.target) || document.querySelector('.panel[aria-modal="true"]')) {
      cancel();
      return;
    }
    if (pending) {
      const target = event.key.length === 1 ? GO.find(([letter]) => letter === event.key.toLowerCase()) : undefined;
      cancel();
      if (target) {
        event.preventDefault();
        closePopover();
        router.navigate(target[1]);
      }
      return;
    }
    if (event.key === 'g') {
      event.preventDefault();
      pending = window.setTimeout(cancel, PENDING_MS);
      hint.hidden = false;
    } else if (event.key === '?') {
      event.preventDefault();
      toggleList();
    }
  });
}
