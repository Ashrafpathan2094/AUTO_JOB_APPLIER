// The Phones page: the phone numbers found in job descriptions (see contacts-page.js).
import { mountContacts } from './contacts-page.js';

export function mount(root, ctx) {
  return mountContacts(root, ctx, { kind: 'phone' });
}
