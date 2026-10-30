import { comingNext } from '../components/empty.js';

export function mount(root) {
  root.replaceChildren(comingNext('Answers', 'Every question asked, grouped, with how it was answered.'));
  return {};
}
