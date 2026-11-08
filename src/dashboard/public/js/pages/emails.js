// The Emails page: the panel that writes and sends an email to each address (email-outreach.js), over the email addresses
// found in job descriptions (contacts-page.js).
import { el } from '../dom.js';
import { mountContacts } from './contacts-page.js';
import { mountOutreach } from './email-outreach.js';

export function mount(root, ctx) {
  const panel = el('section', { class: 'outreach', 'aria-label': 'Email these addresses' });
  const list = el('div');
  root.replaceChildren(panel, list);
  const outreach = mountOutreach(panel, ctx);
  const contacts = mountContacts(list, ctx, { kind: 'email' });
  return {
    update(route) {
      contacts.update?.(route);
    },
    unmount() {
      outreach.unmount?.();
      contacts.unmount?.();
    },
  };
}
