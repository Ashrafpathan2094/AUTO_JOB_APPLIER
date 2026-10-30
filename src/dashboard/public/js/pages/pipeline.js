import { comingNext } from '../components/empty.js';

export function mount(root) {
  root.replaceChildren(comingNext('Pipeline', 'Every stage as a column, with a stage menu on each card.'));
  return {};
}
