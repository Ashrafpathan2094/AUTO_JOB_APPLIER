// The Phones page: the panel that writes and sends a WhatsApp message to each number (whatsapp-outreach.js), over the phone numbers
// found in job descriptions (contacts-page.js). The two read each other, as on the Emails page: a change made in the list reads the
// panel again, a change made in the panel reads the list again, and the panel tells the list when messages are being written or
// sent, so its buttons wait for Stop.
import { el } from '../dom.js';
import { mountContacts } from './contacts-page.js';
import { mountWhatsAppOutreach } from './whatsapp-outreach.js';

export function mount(root, ctx) {
  const panel = el('section', { class: 'outreach', 'aria-label': 'Message these numbers' });
  const list = el('div');
  root.replaceChildren(panel, list);
  let contacts = null;
  const outreach = mountWhatsAppOutreach(panel, ctx, {
    onView: (view) => {
      contacts?.setGoing?.(view.status.state !== 'idle');
      contacts?.setResumeFailed?.(view.drafts.filter((draft) => draft.status === 'sent' && draft.resume === 'failed').map((draft) => draft.number));
    },
    onChanged: () => contacts?.reload?.(),
  });
  contacts = mountContacts(list, ctx, { kind: 'phone', onChanged: () => outreach.reload() });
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
