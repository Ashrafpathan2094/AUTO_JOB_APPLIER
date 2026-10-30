import { comingNext } from '../components/empty.js';

export function mount(root) {
  root.replaceChildren(comingNext('Runs', 'Each run of the tool: when, how long, and what it did.'));
  return {};
}
