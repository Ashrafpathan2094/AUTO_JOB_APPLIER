import { comingNext } from '../components/empty.js';

export function mount(root) {
  root.replaceChildren(comingNext('Companies', 'Applications per company, with the newest status and the cap.'));
  return {};
}
