import { comingNext } from '../components/empty.js';

export function mount(root) {
  root.replaceChildren(comingNext('Applications', 'The table of every application, with filters and a detail panel.'));
  return {};
}
