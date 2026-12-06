// The health page: whether the tool can do its work. The AI providers and what each has done, the AI match and the resume text
// it reads, each site's profile refresh, the last sync, the data files and their sizes, the settings in use, and what this copy
// is. Nothing secret is here: the API never sends a key, a login, a contact detail, or the resume text's hash, and the page shows
// only what it is sent.

import { api, createLoader } from '../api.js';
import { card as baseCard } from '../components/card.js';
import { chip, siteChip } from '../components/chip.js';
import { emptyState, errorCard } from '../components/empty.js';
import { refreshResultChip, sentence, weekText, whenNode } from '../components/refresh.js';
import { simpleTable } from '../components/simple-table.js';
import { skeletonCard } from '../components/skeleton.js';
import { syncButton } from '../components/sync-button.js';
import { syncSites } from '../components/sync.js';
import { el, keepFocus } from '../dom.js';
import { exactTime, formatDateTime, NO_VALUE, number, parseTime, plural, relativeTime } from '../format.js';
import { hrefFor } from '../router.js';
import { siteName } from '../sites.js';

const muted = (text, attrs = {}) => el('span', { class: 'muted', ...attrs, text });

/** A size in bytes in words: "512 B", "1.2 KB", "3.4 MB". */
export function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.round((bytes / 1024) * 10) / 10 + ' KB';
  return Math.round((bytes / (1024 * 1024)) * 10) / 10 + ' MB';
}

/** What a provider is doing now: cooling down until a time, not in use (the state file remembers it, the settings do not list it), or ready. */
export function providerStatus(provider, now = Date.now()) {
  const until = parseTime(provider.cooldownUntil);
  if (!Number.isNaN(until) && until > now) return { key: 'cooling', text: 'Cooling down' };
  if (!provider.configured) return { key: 'unused', text: 'Not in use' };
  return { key: 'ready', text: 'Ready' };
}

function providerCell(provider) {
  const status = providerStatus(provider);
  return el('span', { class: 'cell' }, [
    el('span', { class: 'status-dot status-dot--' + status.key, 'aria-hidden': 'true', title: status.text }),
    el('span', { class: 'cell__text', title: provider.provider, text: provider.provider }),
    el('span', { class: 'sr-only', text: status.text }),
  ]);
}

function cooldownCell(provider) {
  const until = parseTime(provider.cooldownUntil);
  if (Number.isNaN(until) || until <= Date.now()) return muted(NO_VALUE);
  return el('span', { class: 'cell' }, [
    el('span', { class: 'cell__text', title: exactTime(provider.cooldownUntil), text: formatDateTime(provider.cooldownUntil) }),
    el('span', { class: 'cell__text text-warn', text: relativeTime(provider.cooldownUntil) }),
  ]);
}

/** A provider's count, in `tone` (ok, warn, danger) when it is above zero, so a provider that is struggling stands out. */
const count = (key, tone) => (provider) =>
  provider[key] > 0 ? el('span', { class: ['num', tone && `text-${tone}`], text: number(provider[key]) }) : muted('0');

function providersTable(providers) {
  const columns = [
    { label: 'Provider', width: 168, render: providerCell },
    { label: 'Model', render: (p) => (p.model ? el('span', { class: 'cell__text mono', title: p.model, text: p.model }) : muted('not set', { title: 'No model is set for this provider.' })) },
    { label: 'Calls', width: 72, render: count('calls') },
    { label: 'Successes', width: 92, render: count('successes', 'ok') },
    { label: 'Rate limits', width: 96, render: count('rateLimits', 'warn') },
    { label: 'Failures', width: 80, render: count('failures', 'danger') },
    { label: 'Tokens', width: 96, render: count('tokens') },
    { label: 'Cooldown until', width: 188, render: cooldownCell },
    { label: 'Disabled', width: 92, render: (p) => (p.configured ? muted('No') : chip('Yes', { className: 'chip--plain', title: 'Not in AI_PROVIDERS, so the tool does not use it.' })) },
  ];
  return simpleTable({ caption: 'AI providers and what each has done', columns, rows: providers });
}

// ---------------------------------------------------------------------------------------------------------------- the other cards

const fact = (label, value) => el('div', { class: 'fact' }, [el('dt', { text: label }), el('dd', {}, value)]);
const words = (list, none) => (list.length === 0 ? muted(none) : el('div', { class: 'chips' }, list.map((word) => chip(word))));
const orAny = (value, unit) => (value === null || value === undefined ? muted('any') : value + (unit ? ' ' + unit : ''));
const yesNo = (value) => (value ? 'Yes' : 'No');

// Each card's icon and hue, by its id: what the card is about, the same mark wherever that thing shows.
const MARKS = {
  'health-providers': ['bolt', 'amber'],
  'health-ai-usage': ['audit', 'orange'],
  'health-ai-match': ['sparkles', 'violet'],
  'health-posts': ['posts', 'cyan'],
  'health-sites': ['briefcase', 'teal'],
  'health-refresh': ['sync', 'pink'],
  'health-sync': ['sync', 'green'],
  'health-about': ['info', 'slate'],
  'health-files': ['folder', 'orange'],
  'health-settings': ['sliders', 'indigo'],
};

function card(title, { id, aside, body, flush = false }) {
  const [iconName, hue] = MARKS[id] ?? [];
  return baseCard(title, { id, icon: iconName, hue, aside, body, flush });
}

function lastSyncCard(lastSync, ctx) {
  const body = lastSync
    ? el('dl', { class: 'facts' }, [
        fact('When', el('span', { title: exactTime(lastSync.at) }, [formatDateTime(lastSync.at), ' ', muted('(' + relativeTime(lastSync.at) + ')')])),
        fact('Applications the sites list', number(lastSync.applications)),
        fact('Applications with recruiter activity', number(lastSync.recruiterActions)),
      ])
    : el('p', { class: 'page-note', text: 'No sync has been recorded yet. A sync reads the status of every application from each site, and your profile figures from Naukri.' });
  return card('Last sync', { id: 'health-sync', aside: syncButton(ctx, { variant: lastSync ? undefined : 'primary' }), body });
}

function filesCard(files) {
  const columns = [
    { label: 'File', render: (file) => el('span', { class: 'cell__text mono', title: file.name, text: file.name }) },
    { label: 'Size', width: 120, render: (file) => (file.bytes === 0 ? muted('empty or missing', { title: 'The file has no content, or has not been written yet.' }) : el('span', { class: 'num', text: formatBytes(file.bytes) })) },
    { label: 'Lines', width: 90, render: (file) => (file.lines === null ? muted(NO_VALUE) : el('span', { class: 'num', text: number(file.lines) })) },
  ];
  return card('Data files', { id: 'health-files', flush: true, body: simpleTable({ caption: 'Data files with their sizes and line counts', columns, rows: files }) });
}

/** A span of the log in words: "12,345 tokens in 9 calls". */
const usageText = (sums) => number(sums.totalTokens) + ' tokens in ' + plural(sums.calls, 'call');

/**
 * The AI usage: the tokens the AI calls used today, in the last 7 days, and all time, and each provider's all-time tokens, from
 * the call log (data/ai-usage.jsonl), with a link to the Audit page that lists every call.
 */
function aiUsageCard(aiUsage) {
  if (!aiUsage) return null;
  const { today, week, allTime, byProvider } = aiUsage;
  const link = el('a', { href: hrefFor('/audit'), text: 'Open the Audit page' });
  const body =
    allTime.calls === 0
      ? [
          el('p', { class: 'page-note', text: 'No AI call has been recorded yet. Calls are recorded from this version on.' }),
          el('p', { class: 'hint' }, link),
        ]
      : [
          el('dl', { class: 'facts' }, [
            fact('Today', usageText(today)),
            fact('Last 7 days', usageText(week)),
            fact('All time', usageText(allTime)),
            fact('By provider', el('div', { class: 'chips' }, byProvider.map((entry) => chip(entry.provider + ' ' + number(entry.totalTokens), { title: plural(entry.calls, 'call') })))),
          ]),
          el('p', { class: 'hint' }, link),
        ];
  return card('AI usage', { id: 'health-ai-usage', body });
}

/**
 * The AI match: whether applying is gated by the score, your score, which sites' company-site jobs are scored and how many a run
 * may score, whether descriptions are kept, when the resume text last changed, and how many jobs' scores come from it and from
 * earlier texts, with a line when the text changed after the last run. The settings are .env's, named at the foot.
 */
function aiMatchCard(aiMatch) {
  if (!aiMatch) return null;
  const { on, minScore, companySiteSites, companySiteMaxPerRun, keepDescriptions, resumeSince, resumeChangedSinceLastRun, scores } = aiMatch;
  const sites = el(
    'div',
    { class: 'chips' },
    companySiteSites.map((site) => chip(siteName(site.id) + (site.on ? ': scored' : ': not scored'), { tone: site.on ? 'ok' : 'neutral' })),
  );
  const body = [
    el('dl', { class: 'facts' }, [
      fact('Applying', on ? 'Only to jobs scored ' + minScore + ' or more' : 'Not held back by the score'),
      fact('Your score', minScore + ' of 100'),
      fact('Company-site jobs', sites),
      fact('Company-site scores a run', companySiteMaxPerRun === 0 ? 'No limit' : 'At most ' + number(companySiteMaxPerRun)),
      fact('Job descriptions kept', keepDescriptions ? 'Yes, for each scored job' : 'No'),
      fact(
        'Resume text last changed',
        resumeSince ? el('span', { title: 'When a run first read the resume text the last run read: ' + exactTime(resumeSince) }, [formatDateTime(resumeSince), ' ', muted('(' + relativeTime(resumeSince) + ')')]) : muted('No run has read it yet'),
      ),
      fact('Scores from this resume text', plural(scores.current, 'job')),
      fact('Scores from earlier texts', plural(scores.earlier, 'job')),
    ]),
    resumeChangedSinceLastRun
      ? el('p', { class: 'callout', style: { marginTop: 'var(--space-4)' } }, 'Your resume text changed after the last run. Scores made from the earlier text stay on the dashboard, marked as from an earlier resume, and a run scores each job again the next time it meets it.')
      : null,
    el('p', { class: 'hint' }, [
      'Set in ',
      code('.env'),
      ': ',
      code('AI_MATCH_JOBS'),
      ', ',
      code('AI_MATCH_MIN_SCORE'),
      ', ',
      code('AI_MATCH_COMPANY_SITE_JOBS'),
      ', ',
      code('AI_MATCH_COMPANY_SITE_MAX_PER_RUN'),
      ' and ',
      code('AI_MATCH_KEEP_DESCRIPTIONS'),
      '.',
    ]),
  ];
  return card('AI match', { id: 'health-ai-match', body });
}

const LOGIN_WORDS = {
  ok: { text: 'Logged in', tone: 'ok' },
  needed: { text: 'Needs a login: run npm run check-login:linkedin', tone: 'warn' },
  check: { text: 'LinkedIn showed a check: pass it with npm run check-login:linkedin', tone: 'warn' },
};

/**
 * The LinkedIn posts: the newest run that finished (when, what it read, kept, queued and sent, why it stopped early, and whether
 * LinkedIn's login was good when it ended), the search lines, and whether the run itself sends the emails. The settings are
 * .env's, named at the foot.
 */
function postsCard(posts) {
  if (!posts) return null;
  const { lastRun, searches, sendEmails, date, comments, running } = posts;
  const counts = lastRun?.counts;
  const login = lastRun ? (LOGIN_WORDS[lastRun.login] ?? { text: String(lastRun.login), tone: 'neutral' }) : null;
  const body = [
    el('dl', { class: 'facts' }, [
      // The posts run keeps its own run-in-progress file, apart from LinkedIn's apply run (shown in the LinkedIn block of Sites).
      fact('Run in progress', running === true ? 'Yes' : 'No'),
      fact(
        'Last run',
        lastRun
          ? el('span', { title: exactTime(lastRun.at) }, [formatDateTime(lastRun.at), ' ', muted('(' + relativeTime(lastRun.at) + ')'), lastRun.dryRun ? ' ' : null, lastRun.dryRun ? chip('Dry run', { title: 'A dry run queues and sends nothing' }) : null])
          : muted('No run has finished yet'),
      ),
      fact('Login when it ended', login ? chip(login.text, { tone: login.tone }) : muted(NO_VALUE)),
      fact('Posts read', counts ? number(counts.read) + ' (' + number(counts.new) + ' new)' : muted(NO_VALUE)),
      fact('Job posts', counts ? number(counts.jobs) + ' of ' + number(counts.scored) + ' scored' : muted(NO_VALUE)),
      fact('Fit your resume', counts ? number(counts.fit) : muted(NO_VALUE)),
      fact('With an address', counts ? number(counts.withAddress) : muted(NO_VALUE)),
      fact('Addresses queued', counts ? number(counts.queued) : muted(NO_VALUE)),
      fact('Emails the run sent', counts ? number(counts.sent) : muted(NO_VALUE)),
      comments ? fact('Comments', comments.on ? 'Yes, up to ' + number(comments.maxPerRun) + ' a run and ' + number(comments.maxPerDay) + ' a day' : 'No (LINKEDIN_POST_COMMENTS=false)') : null,
      comments ? fact('Comments today', number(comments.madeToday) + ' of ' + number(comments.maxPerDay)) : null,
      fact('Posts asking for a comment', counts ? number(counts.commentAsked ?? 0) : muted(NO_VALUE)),
      fact('Comments the run made', counts ? number(counts.commented ?? 0) : muted(NO_VALUE)),
      fact('Too short to score', counts ? number(counts.short ?? 0) : muted(NO_VALUE)),
      fact('AI could not score', counts ? number(counts.unscored) : muted(NO_VALUE)),
      fact('Stopped early because', lastRun?.stoppedBecause ? lastRun.stoppedBecause : muted(lastRun ? 'It did not stop early' : NO_VALUE)),
      fact('Search lines', words(searches, 'none set')),
      fact('Posts from', date),
      fact('The run sends the emails', sendEmails ? 'Yes' : 'No, the Emails page sends them'),
    ].filter(Boolean)),
    el('p', { class: 'hint' }, ['Set in ', code('.env'), ': ', code('LINKEDIN_POST_SEARCHES'), ', ', code('LINKEDIN_POST_DATE'), ', ', code('LINKEDIN_POST_SEND_EMAILS'), ', ', code('LINKEDIN_POST_COMMENTS'), ', ', code('LINKEDIN_COMMENT_MAX_PER_RUN'), ', ', code('LINKEDIN_COMMENT_MAX_PER_DAY'), ', and the pause after each comment, ', code('LINKEDIN_COMMENT_GAP_MIN_MS'), ' and ', code('LINKEDIN_COMMENT_GAP_MAX_MS'), '. The run is ', code('npm run posts'), '.']),
  ];
  return card('LinkedIn posts', { id: 'health-posts', body });
}

function settingsCard(config) {
  const body = el('dl', { class: 'facts' }, [
    fact('Search keywords', words(config.keywords, 'none set')),
    fact('Locations', words(config.locations, 'any')),
    fact('Experience', orAny(config.experienceYears, config.experienceYears === 1 ? 'year' : 'years')),
    fact('Job age', orAny(config.jobAgeDays, config.jobAgeDays === 1 ? 'day' : 'days')),
    fact('Pages per search', number(config.maxPages)),
    fact('Left out when the title has', words(config.excludeTitleKeywords, 'none')),
    fact('Needed in the title', words(config.requireTitleKeywords, 'none')),
    fact('Applications per run', number(config.maxApplicationsPerRun)),
    fact('Applications per company', number(config.maxApplicationsPerCompany)),
    fact('Dry run', config.dryRun ? 'Yes: nothing is submitted' : 'No'),
    fact('Browser window', config.headless ? 'Hidden' : 'Visible'),
    fact('Sync after each run', yesNo(config.syncAfterRun)),
    fact('Questions nothing can answer', config.guessUnknownAnswers ? 'Guessed' : config.pauseOnUnknownQuestion ? 'Asked in the terminal' : 'The job is marked failed'),
    fact('The AI reads', config.resumeFile ? 'Your resume text: ' + config.resumeFile : 'Your profile file, since no filled resume text was found'),
    fact('AI providers', words(config.providers, 'none')),
  ]);
  return card('Settings in use', { id: 'health-settings', aside: 'Keys and logins are never shown', body });
}

/**
 * A site's search. Wellfound's is the account's own saved search on wellfound.com/jobs, so the settings hold no keywords or
 * places for it and one line says so; the other sites search by their keywords and places. LinkedIn's has its places by name
 * (its own default place when none is set), its job age and pages (when the server sends them), and searches Easy Apply jobs only.
 */
function searchFacts(site) {
  if (site.id === 'wellfound') return [fact('Search', 'Your saved search on wellfound.com/jobs')];
  const linkedin = site.id === 'linkedin';
  const base = [
    fact('Search keywords', words(site.keywords, 'none set')),
    fact(linkedin ? 'Places' : 'Locations', words(site.locations, linkedin ? 'LinkedIn’s own default place' : 'any')),
  ];
  const search = site.linkedinSearch;
  if (!linkedin) return base;
  return [
    ...base,
    fact('Jobs searched', 'Easy Apply jobs only'),
    ...(search ? [fact('Job age', orAny(search.jobAgeDays, 'days or newer')), fact('Pages per search', number(search.maxPages))] : []),
  ];
}

/**
 * One block per site: its own search, caps, dry-run setting, whether its saved browser profile exists, whether a run is going,
 * when it last synced, and a Sync button for a site that has a sync.
 */
function sitesCard(sites, running, lastSyncBySite, ctx) {
  const blocks = (sites ?? []).map((site) => {
    const going = running?.[site.id] === true;
    const synced = lastSyncBySite?.[site.id];
    const canSync = syncSites().includes(site.id);
    return el('section', { class: 'site-block', 'aria-label': site.name }, [
      el('h3', { class: 'section__title' }, [siteChip(site.id), ' ', el('span', { text: site.name }), ' ', going ? chip('running', { tone: 'ok', title: 'A run of this site is going now.' }) : null]),
      el('dl', { class: 'facts' }, [
        ...searchFacts(site),
        fact('Applications per run', number(site.maxApplicationsPerRun)),
        fact('Applications per day', number(site.maxApplicationsPerDay)),
        fact('Dry run', site.dryRun ? 'Yes: nothing is submitted' : 'No'),
        fact('Saved browser profile', site.profileExists ? 'Present' : muted('Not yet: log in once')),
        fact('Run in progress', going ? 'Yes' : 'No'),
        canSync
          ? fact('Last sync', synced ? el('span', { title: exactTime(synced) }, [formatDateTime(synced), ' ', muted('(' + relativeTime(synced) + ')')]) : muted('Never'))
          : null,
      ]),
      canSync ? el('div', { class: 'site-block__actions' }, syncButton(ctx, { site: site.id })) : null,
    ]);
  });
  return card('Sites', { id: 'health-sites', aside: plural(blocks.length, 'site'), body: el('div', { class: 'site-blocks' }, blocks) });
}

// ---------------------------------------------------------------------------------------------------------------- profile refresh

const code = (text) => el('code', { text });

/** The command that puts a site's saved login right. */
const checkLogin = (site) => (site === 'naukri' ? 'npm run check-login' : 'npm run check-login:' + site);

/** Whole days since a time, at least one. */
const daysSince = (at) => Math.max(1, Math.floor((Date.now() - parseTime(at)) / 86_400_000));

/** A time in a sentence: "15 Nov, 09:30", with the exact time as its title. */
const timeText = (at) => el('span', { title: exactTime(at), text: formatDateTime(at) });

/**
 * What a refresh that ran and did not work came to, with its own line, which may be the only place that says what to do (a
 * headline at Naukri's length limit, say).
 */
function refreshProblem(site, judged) {
  const when = ['The refresh of ', timeText(judged.at)];
  const own = judged.detail ? ' ' + sentence(judged.detail) : '';
  if (judged.result === 'check_shown') {
    return [...when, ' stopped at a check.' + own + ' Run ', code(checkLogin(site)), ', pass the check in the window, then run ', code('npm run refresh:' + site), '.'];
  }
  if (judged.result === 'unchanged') return [...when, ' did not count.' + own];
  return own ? [...when, ' failed.' + own] : [...when, ' failed. Run ', code('npm run refresh:' + site), ' to try again.'];
}

/**
 * What a warning of the API (SiteRefresh.warnings) asks of you, as text and nodes. The ones about the refresh itself go by the
 * newest refresh that ran (`judged`); one left for later learned nothing.
 */
function refreshWarning(warning, { site, judged, visibility, headlineOff }) {
  switch (warning) {
    case 'login_needed':
      return ['The refresh of ', timeText(judged.at), ' found the saved login expired. Run ', code(checkLogin(site)), ', log in in the window, then run ', code('npm run refresh:' + site), '.'];
    case 'refresh_problem':
      return refreshProblem(site, judged);
    case 'profile_stale': {
      const ago = plural(daysSince(visibility.profileChangedAt.value), 'day') + ' ago';
      // With NAUKRI_REFRESH_HEADLINE=false a refresh only opens the profile, which does not move Naukri's last-change time.
      if (headlineOff) {
        return [
          'Your profile last changed on Naukri ' + ago + ', and your refreshes only open it (NAUKRI_REFRESH_HEADLINE=false), which does not move that time. Recruiters can sort their search by how recently a profile changed. Set ',
          code('NAUKRI_REFRESH_HEADLINE=true'),
          ' in ',
          code('.env'),
          '.',
        ];
      }
      return ['Your profile last changed on Naukri ' + ago + '. Recruiters can sort their search by how recently a profile changed. Run ', code('npm run refresh:naukri'), '.'];
    }
    case 'employers_cannot_find':
      return ['Employers cannot find your resume. Turn on \u201cEmployers can find you\u201d in the Sourcing status on profile.indeed.com.'];
    case 'hidden_from_recruiters':
      return [
        'Your job-search status' + (visibility.jobSearchStatus ? ', ' + visibility.jobSearchStatus.value + ',' : '') + ' hides your profile from recruiters. Set it to Ready to interview or Open to offers on Wellfound.',
      ];
    case 'profile_steps':
      return ['Wellfound still asks for ' + plural(visibility.pendingProfileSteps.value, 'profile step') + '. Finish them on wellfound.com, so recruiters see a whole profile.'];
    default:
      return null;
  }
}

/** A fact the refresh read, in the warning colour when it is what a warning is about. */
const toned = (text, warn) => el('span', { class: warn ? 'text-warn' : undefined, text });

/** " (read 9 Nov, 09:30)" after a status that the newest refresh that ran did not read itself, so an older reading says how old it is. */
const readNote = (reading, judged) => (judged && reading.at !== judged.at ? muted(' (read ' + formatDateTime(reading.at) + ')', { title: exactTime(reading.at) }) : null);

/** The site's profile, each fact from the newest refresh that read it. */
function visibilityFacts({ site, judged, visibility, warnings }) {
  const notRead = () => muted('Not read yet');
  if (site === 'naukri') {
    const changed = visibility.profileChangedAt;
    return [fact('Profile last changed', changed ? whenNode(changed.value, { className: warnings.includes('profile_stale') ? 'text-warn' : undefined }) : notRead())];
  }
  if (site === 'indeed') {
    const status = visibility.sourcingStatus;
    return [fact('Sourcing status', status ? [toned(status.value, visibility.employersCanFindYou?.value === false), readNote(status, judged)] : notRead())];
  }
  if (site === 'wellfound') {
    const status = visibility.jobSearchStatus;
    const steps = visibility.pendingProfileSteps;
    return [
      fact('Job-search status', status ? [toned(status.value, visibility.visibleToRecruiters?.value === false), readNote(status, judged)] : notRead()),
      fact('Profile steps left', steps ? [toned(number(steps.value), steps.value > 0), readNote(steps, judged)] : notRead()),
      fact('Last active, as Wellfound saw it', visibility.lastActive ? whenNode(visibility.lastActive.value) : notRead()),
    ];
  }
  return [];
}

/** One site's profile refresh: the newest, the newest that worked, the last 7 days, the profile's visibility, and what needs you. */
function refreshBlock(refresh) {
  const { site, last, judged } = refresh;
  const name = siteName(site);
  const heading = el('h3', { class: 'section__title' }, [siteChip(site), ' ', el('span', { text: name })]);
  if (last === null) {
    return el('section', { class: 'site-block', 'aria-label': name + ' profile refresh' }, [
      heading,
      el('dl', { class: 'facts' }, [fact('Last refresh', muted('Never'))]),
      el('p', { class: 'hint' }, [code('npm run refresh:' + site), ' refreshes ' + name + ' alone.']),
    ]);
  }
  const warnings = refresh.warnings.map((warning) => refreshWarning(warning, refresh)).filter(Boolean);
  // The newest refresh's own line, unless a warning below already carries it.
  const ownLine = last.detail && !(refresh.warnings.includes('refresh_problem') && judged?.at === last.at);
  return el('section', { class: 'site-block', 'aria-label': name + ' profile refresh' }, [
    heading,
    el('dl', { class: 'facts' }, [
      fact('Last refresh', whenNode(last.at)),
      fact('Result', refreshResultChip(last.result, last.detail)),
      fact('Last one that worked', refresh.lastWorkedAt ? whenNode(refresh.lastWorkedAt) : muted('None yet')),
      fact('Refreshes in the last 7 days', weekText(refresh.lastWeek)),
      ...visibilityFacts(refresh),
    ]),
    ownLine ? el('p', { class: 'hint', text: sentence(last.detail) }) : null,
    warnings.length > 0 ? el('div', { class: 'refresh-warnings' }, warnings.map((parts) => el('p', { class: 'callout' }, parts))) : null,
  ]);
}

/** One block per site, or what to run when no refresh has been recorded at all. */
function refreshCard(refreshes) {
  const sites = refreshes ?? [];
  const body = sites.some((refresh) => refresh.last !== null)
    ? el('div', { class: 'site-blocks' }, sites.map(refreshBlock))
    : el('p', { class: 'page-note' }, [
        'No profile refresh has been recorded yet. Run ',
        code('npm run refresh'),
        ' to refresh your profile on each site so recruiters find it, or schedule it with ',
        code('npm run refresh:schedule'),
        '.',
      ]);
  return card('Profile refresh', { id: 'health-refresh', body });
}

// The commands of package.json a person runs (the study scripts and the typecheck are left out). A line with several commands
// has one for each site.
const COMMANDS = [
  [['npm run apply'], 'Applies to jobs on Naukri and records the run (the same as npm run apply:naukri).'],
  [['npm run apply:indeed'], 'Applies to Easily-apply jobs on Indeed, in a dry run until INDEED_DRY_RUN=false.'],
  [['npm run apply:wellfound'], 'Applies to jobs on Wellfound with a note written for each, in a dry run until WELLFOUND_DRY_RUN=false.'],
  [['npm run apply:linkedin'], 'Applies to LinkedIn\u2019s Easy Apply jobs, in a dry run until LINKEDIN_DRY_RUN=false.'],
  [['npm run linkedin'], 'The LinkedIn apply run, then the posts run, in one window, since the two share one saved login.'],
  [['npm run posts'], 'Reads LinkedIn posts for job openings that fit your resume and queues the addresses they hold. npm run linkedin runs it after the apply run.'],
  [['npm run apply:all'], 'Starts every site\u2019s apply run at once, LinkedIn\u2019s among them, each in a window of its own.'],
  [['npm run all'], 'Starts the Naukri, Indeed, and Wellfound runs and one LinkedIn window (its apply run, then its posts run) at once, each in a window of its own.'],
  [['npm run sync'], 'Reads the status of each application and your profile figures from Naukri.'],
  [['npm run sync:indeed'], 'Reads the status of each Indeed application from Indeed\u2019s My jobs page.'],
  [['npm run sync:wellfound'], 'Reads the status of each Wellfound application from Wellfound\u2019s applications page.'],
  [['npm run refresh'], 'Refreshes your profile on each site so recruiters find it: saves your Naukri headline so Naukri records a change, and visits Indeed and Wellfound while logged in.'],
  [['npm run refresh:schedule'], 'Runs npm run refresh by itself each day with Windows Task Scheduler, every 30 minutes from 9:00 to 12:00 unless you change it. npm run refresh:unschedule removes it.'],
  [['npm run check-login', 'npm run check-login:indeed', 'npm run check-login:wellfound', 'npm run check-login:linkedin'],'Checks the site\u2019s saved login, and lets you log in in the window when there is none.'],
  [['npm run check-login:whatsapp'], 'Opens WhatsApp Web and waits for you to scan its code with your phone, so the Phones page can send your messages from your own WhatsApp.'],
  [['npm run browser', 'npm run browser:indeed', 'npm run browser:wellfound', 'npm run browser:linkedin'],'Opens Chrome on the site\u2019s saved profile with nothing driving it, for you to use. Not while that site\u2019s run or sync is going.'],
  [['npm run browser:whatsapp'], 'Opens Chrome on the saved WhatsApp Web profile with nothing driving it, for you to use. Not while the Phones page is sending.'],
  [['npm run test-ai'], 'Sends one sample question to your AI providers and shows the reply.'],
  [['npm run dashboard'], 'Opens this dashboard.'],
];

function aboutCard({ version, dataDir }) {
  const body = [
    el('dl', { class: 'facts facts--single' }, [fact('Version', version), fact('Data folder', el('code', { class: 'path', text: dataDir }))]),
    el('h3', { class: 'section__title about__title', text: 'Commands to know' }),
    el('ul', { class: 'commands' }, COMMANDS.map(([commands, text]) => el('li', { class: 'commands__item' }, [...commands.map((command) => el('code', { text: command })), el('span', { class: 'muted', text })]))),
  ];
  return card('About', { id: 'health-about', body });
}

// ---------------------------------------------------------------------------------------------------------------- the page

const skeletonView = () =>
  el('div', { class: 'stack', 'aria-busy': 'true' }, [
    skeletonCard({ height: 190, titleWidth: 120, flush: true }),
    skeletonCard({ height: 200, titleWidth: 140 }),
    el('div', { class: 'card-grid' }, [skeletonCard({ height: 110 }), skeletonCard({ height: 110 })]),
    el('div', { class: 'card-grid' }, [skeletonCard({ height: 240 }), skeletonCard({ height: 240 })]),
  ]);

export function mount(root, ctx) {
  const loader = createLoader(ctx.signal);
  let loaded = false;

  function render(health) {
    const providers = health.providers.length > 0
      ? providersTable(health.providers)
      : el('div', {}, emptyState({ icon: 'health', title: 'No AI providers', text: ['No provider is listed in ', el('code', { text: 'AI_PROVIDERS' }), ', so the tool answers questions with rules and your own answers only.'] }));
    const note = el('p', { class: 'page-note' }, 'The state of the tool as it is now. The date range does not apply here.');
    const nodes = [
      note,
      card('Providers', { id: 'health-providers', flush: true, aside: plural(health.providers.length, 'provider'), body: providers }),
      aiUsageCard(health.aiUsage),
      aiMatchCard(health.aiMatch),
      postsCard(health.posts),
      sitesCard(health.config?.sites, health.running, health.lastSyncBySite, ctx),
      refreshCard(health.profileRefresh),
      el('div', { class: 'card-grid' }, [lastSyncCard(health.lastSync, ctx), aboutCard(health)]),
      el('div', { class: 'card-grid' }, [filesCard(health.files), settingsCard(health.config)]),
    ];
    keepFocus(root, () => root.replaceChildren(el('div', { class: 'stack' }, nodes)));
  }

  async function load({ quiet = false } = {}) {
    if (ctx.signal.aborted) return;
    if (!quiet || !loaded) root.replaceChildren(skeletonView());
    try {
      const result = await loader.run((signal) => api.get('/api/health', undefined, { signal }));
      if (result === null) return;
      loaded = true;
      render(result.value);
    } catch (error) {
      if (quiet && loaded) return;
      loaded = false;
      root.replaceChildren(errorCard({ title: 'Could not load the health of the tool', message: error.message, onRetry: () => load() }));
    }
  }

  ctx.onDataChanged(() => load({ quiet: true }));
  void load();
  return {};
}
