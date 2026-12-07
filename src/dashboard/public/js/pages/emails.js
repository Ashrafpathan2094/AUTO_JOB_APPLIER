// The Emails page: the panel that writes and sends an email to each address (email-outreach.js), over the email addresses
// found in job descriptions and added by hand (contacts-page.js). The two read each other: a change made in the list reads the
// panel again, and the panel tells the list when emails are being written or sent, so its buttons wait for Stop.
import { el } from '../dom.js';
import { mountContacts } from './contacts-page.js';
import { mountOutreach } from './email-outreach.js';

export function mount(root, ctx) {
  const panel = el('section', { class: 'outreach', 'aria-label': 'Email these addresses' });
  const list = el('div');
  root.replaceChildren(panel, list);
  let contacts = null;
  const outreach = mountOutreach(panel, ctx, { onView: (view) => contacts?.setGoing?.(view.status.state !== 'idle'), onChanged: () => contacts?.reload?.() });
  contacts = mountContacts(list, ctx, { kind: 'email', onChanged: () => outreach.reload() });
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
