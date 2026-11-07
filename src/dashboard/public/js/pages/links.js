// The Links page: the links found in job descriptions (see contacts-page.js).
import { mountContacts } from './contacts-page.js';

export function mount(root, ctx) {
  return mountContacts(root, ctx, { kind: 'link' });
}
