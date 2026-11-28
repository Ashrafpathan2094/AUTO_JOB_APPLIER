// The sites the dashboard knows, from /api/sites: each one's id, name, short label, and application count. The list is read at
// boot and again when data changes; until it arrives, the sites the tool ships with stand in, with no count (none is known
// yet, and a zero would say there are none), so chips and the switch can render at once. A site not in the list is shown by
// its id.

import { api } from './api.js';
import { emit, setKnownSites } from './state.js';

const FALLBACK = [
  { id: 'naukri', name: 'Naukri', short: 'N', syncs: true },
  { id: 'indeed', name: 'Indeed', short: 'In', syncs: true },
  { id: 'wellfound', name: 'Wellfound', short: 'W', syncs: true },
];

// LinkedIn is a source of posts, not a site the tool applies on: it is not in /api/sites and not in the site switch, but a post's
// addresses on the Emails and Links pages carry its chip.
const EXTRA = { linkedin: { name: 'LinkedIn', short: 'Li' } };

let list = FALLBACK;
let loaded = false;

/** Reads the list from the server. A failure keeps the list as it is; the pages still work. */
export async function loadSites() {
  try {
    const next = await api.get('/api/sites');
    if (!Array.isArray(next)) return;
    list = next.filter((site) => site && typeof site.id === 'string' && typeof site.name === 'string');
    loaded = true;
    setKnownSites(list.map((site) => site.id));
    emit('sites', list);
  } catch {
    // The dashboard server will be asked again on the next change.
  }
}

/** The sites, in the server's order. */
export const sites = () => list;

/** Whether the list has been read from the server yet. */
export const sitesLoaded = () => loaded;

export const siteName = (id) => list.find((site) => site.id === id)?.name ?? EXTRA[id]?.name ?? String(id);

export const siteShort = (id) => list.find((site) => site.id === id)?.short ?? EXTRA[id]?.short ?? String(id).slice(0, 2);
