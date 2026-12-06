import { join } from 'node:path';
import type { PortalId } from '../core/types';

/** One job site the tool knows: what to call it, the short label chips use, and the daily cap its settings start from. */
export interface SiteInfo {
  id: PortalId;
  name: string;
  short: string;
  defaultDailyCap: number;
  /** Whether the site has a status sync, which the dashboard's Sync menu offers. */
  syncs: boolean;
}

/** The sites, in the order the commands, settings, and dashboard list them. */
export const SITES: readonly SiteInfo[] = [
  { id: 'naukri', name: 'Naukri', short: 'N', defaultDailyCap: 50, syncs: true },
  { id: 'indeed', name: 'Indeed', short: 'In', defaultDailyCap: 25, syncs: true },
  // Wellfound's limit on applications is unknown, so its cap starts low.
  { id: 'wellfound', name: 'Wellfound', short: 'W', defaultDailyCap: 20, syncs: true },
  // LinkedIn gives no number for its Easy Apply limit, so its cap starts low. It has no status sync.
  { id: 'linkedin', name: 'LinkedIn', short: 'Li', defaultDailyCap: 20, syncs: false },
];

/** True only for the ids in SITES. */
export function isSiteId(value: string): value is PortalId {
  return SITES.some((site) => site.id === value);
}

/** Throws for an id that is not in SITES: a programming error, not a configuration one. */
export function siteInfo(id: PortalId): SiteInfo {
  const site = SITES.find((candidate) => candidate.id === id);
  if (!site) throw new Error(`Unknown site "${id}"`);
  return site;
}

/**
 * Where a site keeps its saved browser profile: Naukri's is the original folder, and every later site has its own under its name.
 * LinkedIn's is data/linkedin/browser-profile, the folder the posts run already uses (LINKEDIN_PROFILE_DIR), so one login serves both.
 */
export function browserProfileDir(dataDir: string, site: PortalId): string {
  return site === 'naukri' ? join(dataDir, 'browser-profile') : join(dataDir, site, 'browser-profile');
}

/** India keeps no daylight time, so its clocks are always UTC+05:30. */
const INDIA_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/**
 * The calendar day in India, as YYYY-MM-DD, that an ISO time falls on, whatever zone this machine is in. Naukri counts its
 * daily limit by this day: its times are Indian Standard Time, and a rolling 24 hours would have counted the 13 applications
 * of 2026-10-31 and refused those of 2026-11-01 well before the 50th, which it did not. Every site's daily cap counts by it.
 */
export function indiaDay(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso.slice(0, 10) : new Date(ms + INDIA_OFFSET_MS).toISOString().slice(0, 10);
}
