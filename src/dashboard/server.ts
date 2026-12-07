import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import type { ProviderStateStore } from '../ai/provider-state';
import type { Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import type { AddedEmailsStore } from '../storage/added-emails-store';
import type { AnnotationStore } from '../storage/annotation-store';
import type { ApplicationStore } from '../storage/application-store';
import type { StatusStore } from '../storage/naukri-status-store';
import type { PerformanceStore } from '../storage/performance-store';
import type { QaStore } from '../storage/qa-store';
import type { JdContactsStore } from '../storage/jd-contacts-store';
import type { AiUsageStore } from '../storage/ai-usage-store';
import type { JobDescriptionStore } from '../storage/job-description-store';
import type { JobMatchStore } from '../storage/job-match-store';
import type { LinkedInCommentsStore } from '../storage/linkedin-comments-store';
import type { LinkedInPostsStore } from '../storage/linkedin-posts-store';
import type { PostRunsStore } from '../storage/post-runs-store';
import type { RunStore } from '../storage/run-store';
import type { AiMatchSettings, ProfileTerms } from './aggregate';
import { isAllowedRequest } from './request-guard';
import { ROUTES } from './routes';
import type { SyncRunner } from './sync-runner';
import type { OutreachService } from '../email/dashboard-outreach';
import type { WhatsAppService } from '../whatsapp/dashboard-outreach';

/**
 * The part of the configuration the dashboard shows. It holds no key, no login, and nothing from the profile, so no route can
 * send what it was never given.
 */
export interface DashboardSettings {
  keywords: string[];
  locations: string[];
  experienceYears: number | null;
  jobAgeDays: number | null;
  maxPages: number;
  excludeTitleKeywords: string[];
  requireTitleKeywords: string[];
  maxApplicationsPerRun: number;
  maxApplicationsPerCompany: number;
  dryRun: boolean;
  headless: boolean;
  syncAfterRun: boolean;
  /** The filled resume text the AI reads, or null when it reads the profile. */
  resumeFile: string | null;
  /** Whether a question nothing else can answer is guessed, asked at the terminal, or fails the job. */
  guessUnknownAnswers: boolean;
  pauseOnUnknownQuestion: boolean;
  /** The AI providers in use, by name and model. */
  providers: Array<{ name: string; model: string | null }>;
  /** Each site's own settings, and whether its saved browser profile exists. */
  sites: Array<{
    id: PortalId;
    name: string;
    dryRun: boolean;
    maxApplicationsPerRun: number;
    maxApplicationsPerDay: number;
    keywords: string[];
    locations: string[];
    profileExists: boolean;
    /**
     * LinkedIn's search lines beyond its keywords and places (LINKEDIN_JOB_AGE_DAYS, _MAX_PAGES); left out for every other site.
     * A job age of null is no limit.
     */
    linkedinSearch?: { jobAgeDays: number | null; maxPages: number };
  }>;
  /** The AI match settings: whether applying is gated by the score, the threshold, the company-site sites, and the rest. */
  aiMatch: AiMatchSettings;
  /** The LinkedIn posts settings the Posts page and Health show (LINKEDIN_POST_*). */
  posts: {
    searches: string[];
    date: string;
    /** The lowest score an opening may get and still be emailed. */
    minScore: number;
    sendEmails: boolean;
    /** Whether a live run comments the words a post asks for (LINKEDIN_POST_COMMENTS), and its two caps. */
    comments: boolean;
    commentMaxPerRun: number;
    commentMaxPerDay: number;
  };
}

export interface DashboardDeps {
  applications: Pick<ApplicationStore, 'readAll'>;
  qaStore: Pick<QaStore, 'readAll'>;
  /** Every site's status file, read as one list. */
  statuses: Pick<StatusStore, 'readAll'>;
  performance: Pick<PerformanceStore, 'readAll'>;
  runs: Pick<RunStore, 'readAll'>;
  /** The links, email addresses, and phone numbers found in job descriptions (jd-contacts.jsonl), for the Links, Emails, and Phones pages. */
  jdContacts: Pick<JdContactsStore, 'readAll'>;
  /** The AI's scores (job-matches.jsonl): the newest of each job is the score every page shows. */
  matches: Pick<JobMatchStore, 'latestById'>;
  /**
   * The hash of the resume text the AI reads now, worked out as a run works it out, from the profile and resume files as they are
   * when asked; null when the profile cannot be read. It only marks scores from an earlier text, and is never sent.
   */
  resumeHash: () => string | null;
  /** Every LinkedIn post a run read (linkedin-posts.jsonl): the newest line of each post is what the Posts page shows. */
  posts: Pick<LinkedInPostsStore, 'readAll'>;
  /** The comments the posts runs made or tried (linkedin-comments.jsonl), for the Posts page and Health. */
  comments: Pick<LinkedInCommentsStore, 'readAll' | 'countMadeOnDay'>;
  /** The posts runs' start and finish lines (linkedin-post-runs.jsonl), for Health. */
  postRuns: Pick<PostRunsStore, 'latestFinished'>;
  /** Every AI call the tool made (ai-usage.jsonl), for the Audit page and Health. */
  aiUsage: Pick<AiUsageStore, 'readAll'>;
  /** The description kept for each scored job (job-descriptions), read when the detail panel asks for one. */
  descriptions: Pick<JobDescriptionStore, 'read'>;
  /** The owner's notes. The dashboard reads them and, on a POST, appends a line. */
  annotations: Pick<AnnotationStore, 'readAll' | 'append' | 'appendMany'>;
  providerState: Pick<ProviderStateStore, 'load'>;
  publicDir: string;
  /** The data folder: screenshots are served from its `screenshots` folder, and the run state file is read from it. */
  dataDir: string;
  settings: DashboardSettings;
  /**
   * What the profile says of itself, or nothing when it cannot be read: its skills (which the visibility route returns) and its
   * title and headline (which only decide which searched keywords it covers). Nothing else of the profile leaves the loader.
   */
  profile: () => ProfileTerms;
  /** Runs each site's sync in this process, one at a time per site. A site with no sync has no runner. */
  sync: Partial<Record<PortalId, Pick<SyncRunner, 'start' | 'status'>>>;
  /** The Emails page's emailing (writing and sending emails to the addresses found); left out, its routes answer 404. */
  outreach?: OutreachService;
  /** The Phones page's WhatsApp messaging (writing and sending messages to the numbers found); left out, its routes answer 404. */
  whatsapp?: WhatsAppService;
  /** The addresses the owner added by hand (email-added.jsonl), listed on the Emails page; left out, none is listed. */
  addedEmails?: Pick<AddedEmailsStore, 'latest'>;
  version: string;
  logger?: Logger;
  // Undefined means the machine's local zone.
  timeZone?: string;
  // Undefined means the real clock.
  now?: () => Date;
}

// Sent with a page only. Nothing from another origin loads and no inline script runs, even if page data were ever
// rendered as markup. The page's own scripts and stylesheets are same-origin, and the page sets sizes through the CSSOM,
// which this policy allows. A drawing opened by itself gets the same policy, since a drawing can carry script. No site may
// put the page in a frame (default-src does not cover that, so frame-ancestors and the older header say it): inside a
// frame every request is same-origin, and the host and write guards would let a hidden overlay steer clicks onto its buttons.
const PAGE_HEADERS: OutgoingHttpHeaders = {
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
};

// A Map, not an object literal: a plain object would answer a lookup such as "__proto__" with an inherited value.
const STATIC_TYPES = new Map<string, { type: string; headers?: OutgoingHttpHeaders }>([
  ['.html', { type: 'text/html; charset=utf-8', headers: PAGE_HEADERS }],
  ['.css', { type: 'text/css; charset=utf-8' }],
  ['.js', { type: 'text/javascript; charset=utf-8' }],
  ['.svg', { type: 'image/svg+xml', headers: PAGE_HEADERS }],
  ['.png', { type: 'image/png' }],
  ['.ico', { type: 'image/x-icon' }],
  ['.woff2', { type: 'font/woff2' }],
]);

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: OutgoingHttpHeaders = {}): void {
  // Serialize before writing the head, so a body that cannot be encoded can still become a 500.
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(payload);
}

function isNotFound(err: unknown): boolean {
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  // A folder where a file was asked for, or a file where a folder was, is as missing as a file that is not there.
  return code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR';
}

/**
 * The file a path asks for under the public folder, or undefined when it asks for anything else: a type that is not one of
 * the page's own, a path that leaves the folder (checked on the resolved path, after decoding), or one with a colon or a
 * backslash, which Windows would read as a drive or a stream.
 */
function staticTarget(publicDir: string, pathname: string): { file: string; ext: string } | undefined {
  let relative: string;
  try {
    relative = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (relative === '/') relative = '/index.html';
  if (relative.includes('\0') || /[\\:]/.test(relative)) return undefined;
  const ext = extname(relative).toLowerCase();
  if (!STATIC_TYPES.has(ext)) return undefined;
  const root = resolve(publicDir);
  const file = resolve(root, `.${relative}`);
  return file.startsWith(root + sep) ? { file, ext } : undefined;
}

/** What a route handler works with. The response helpers are here so a route does not need the server module. */
export interface RouteContext {
  deps: DashboardDeps;
  req: IncomingMessage;
  url: URL;
  /** The named groups of the route's pattern, decoded. */
  params: Record<string, string>;
  json(status: number, body: unknown, headers?: OutgoingHttpHeaders): void;
  send(status: number, body: Buffer | string, headers: OutgoingHttpHeaders): void;
}

export interface Route {
  method: 'GET' | 'POST';
  pattern: RegExp;
  handler: (context: RouteContext) => Promise<void> | void;
}

function decodedGroups(groups: Record<string, string> | undefined): Record<string, string> | undefined {
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(groups ?? {})) {
    try {
      params[name] = decodeURIComponent(value);
    } catch {
      return undefined;
    }
  }
  return params;
}

async function handle(deps: DashboardDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://localhost');
  } catch {
    sendJson(res, 400, { error: 'invalid url' });
    return;
  }
  const path = url.pathname;

  // HEAD takes the GET routes; Node sends no body for it.
  const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
  const allowed = new Set<string>();
  for (const route of ROUTES) {
    const match = route.pattern.exec(path);
    if (match === null) continue;
    if (route.method !== method) {
      allowed.add(route.method);
      continue;
    }
    const params = decodedGroups(match.groups);
    if (params === undefined) {
      sendJson(res, 400, { error: 'invalid path' });
      return;
    }
    await route.handler({
      deps,
      req,
      url,
      params,
      json: (status, body, headers) => sendJson(res, status, body, headers),
      send: (status, body, headers) => {
        res.writeHead(status, { 'cache-control': 'no-store', ...headers });
        res.end(body);
      },
    });
    return;
  }
  if (allowed.size > 0 || method !== 'GET') {
    const methods = allowed.size > 0 ? [...allowed].sort() : ['GET'];
    sendJson(res, 405, { error: 'method not allowed' }, { allow: (methods.includes('GET') ? [...methods, 'HEAD'] : methods).join(', ') });
    return;
  }

  const target = staticTarget(deps.publicDir, path);
  if (target !== undefined) {
    let body: Buffer;
    try {
      body = await readFile(target.file);
    } catch (err) {
      if (!isNotFound(err)) throw err;
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const kind = STATIC_TYPES.get(target.ext);
    res.writeHead(200, { 'content-type': kind?.type ?? 'application/octet-stream', 'cache-control': 'no-store', ...kind?.headers });
    res.end(body);
    return;
  }
  sendJson(res, 404, { error: 'not found' });
}

// Only the first line of an internal failure goes to the log. The client gets the generic body.
function firstLine(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.split(/\r?\n/, 1)[0];
}

export function createDashboardServer(deps: DashboardDeps): Server {
  return createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    // Checked before routing, so a rebinding page gets nothing from any route.
    if (!isAllowedRequest(req.headers, req.socket.localPort)) {
      sendJson(res, 421, { error: 'misdirected request' });
      return;
    }
    handle(deps, req, res).catch((err: unknown) => {
      deps.logger?.error(`dashboard: request failed: ${firstLine(err)}`);
      // A head already on the wire cannot carry a 500, so end the response that was started.
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, 500, { error: 'internal error' });
    });
  });
}
