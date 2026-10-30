import { comingNext } from '../components/empty.js';

export function mount(root) {
  root.replaceChildren(comingNext('Overview', 'The key figures, charts, and the things that need you.'));
  return {};
}
