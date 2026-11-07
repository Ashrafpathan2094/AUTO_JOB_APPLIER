// The Emails page: the email addresses found in job descriptions (see contacts-page.js).
import { mountContacts } from './contacts-page.js';

export function mount(root, ctx) {
  return mountContacts(root, ctx, { kind: 'email' });
}
