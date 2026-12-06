// What the detail panel shows under its tabs, built from the detail the API returns: the facts and skills, the AI's match, the
// job's kept description, the questions and answers, and the timeline. Everything is set as text.

import { api, isAbort } from '../api.js';
import { el, icon, uid } from '../dom.js';
import { exactTime, formatDateTime, keywordForm, NO_VALUE, number, parseTime, percent, plural, relativeTime } from '../format.js';
import { siteName } from '../sites.js';
import { chip, matchBar, scoreChip, sourceChip, stageChip, statusChip } from './chip.js';
import { errorCard } from './empty.js';
import { skeletonLines } from './skeleton.js';

const muted = (text) => el('span', { class: 'muted', text });
const orMuted = (value) => (value === null || value === undefined || value === '' ? muted(NO_VALUE) : value);
const fact = (label, value) => el('div', { class: 'fact' }, [el('dt', { text: label }), el('dd', {}, value)]);
const section = (title, ...content) => el('section', { class: 'section' }, [el('h3', { class: 'section__title', text: title }), content]);

const MATCH_PARTS = [
  ['industry', 'Industry'],
  ['experience', 'Experience'],
  ['functionalArea', 'Functional area'],
  ['keySkills', 'Key skills'],
  ['earlyApplicant', 'Early applicant'],
  ['location', 'Location'],
];

const MATCH_TONES = { COMPLETE: 'ok', HIGH: 'ok', MEDIUM: 'warn', LOW: 'danger' };

function kindNote(row) {
  const reason = row.reason ? el('code', { text: row.reason }) : null;
  if (row.kind === 'unknown') {
    return el('div', { class: 'callout' }, [`Apply was clicked but no confirmation was seen. Check the application on ${siteName(row.portal)}.`, reason ? [' Reason: ', reason] : null]);
  }
  if (row.kind === 'failed') return el('div', { class: 'callout' }, ['The tool could not finish this application.', reason ? [' Reason: ', reason] : null]);
  if (row.kind === 'skipped') return el('p', { class: 'hint' }, ['Skipped by the tool.', reason ? [' Reason: ', reason] : null]);
  if (row.kind === 'site_only') return el('p', { class: 'hint', text: 'Applied outside the tool. The site lists it, so it is tracked here.' });
  return null;
}

function factsList(detail) {
  const { row, naukri, job } = detail;
  const status = row.status?.text
    ? [statusChip(row.status.text), ' ', muted(relativeTime(row.status.at))]
    : muted(row.status ? 'No status yet' : 'Not synced');
  const hasScore = naukri?.arsScore !== null && naukri?.arsScore !== undefined;
  const rating = naukri?.matchScore ? chip(naukri.matchScore, { tone: MATCH_TONES[naukri.matchScore] ?? 'neutral', title: 'Naukri\u2019s rating of the match' }) : null;
  const count = (value) => (value === null || value === undefined ? muted(NO_VALUE) : number(value));
  const applicants = naukri?.totalApplicants;
  // A skipped or failed job was never applied to: its time is when the tool skipped it or tried.
  const whenLabel = row.kind === 'skipped' ? 'Skipped' : row.kind === 'failed' ? 'Tried' : 'Applied';
  // Every site with a sync has statuses; only Naukri has match scores and applicant counts, so other rows leave those out.
  const naukriFacts = row.portal === 'naukri'
    ? [
        fact('Match score', hasScore ? el('span', { class: 'cell' }, [matchBar(naukri.arsScore), rating]) : muted(NO_VALUE)),
        fact('Applicants', applicants === null || applicants === undefined ? muted(NO_VALUE) : plural(applicants, 'applicant')),
      ]
    : [];
  return el('dl', { class: 'facts' }, [
    row.appliedDateKnown === false
      ? fact(whenLabel, el('span', { title: `${siteName(row.portal)} gives no date for this application.` }, ['Not known', ' ', muted(`(a sync first listed it ${relativeTime(row.appliedAt)})`)]))
      : fact(whenLabel, el('span', { title: exactTime(row.appliedAt) }, [formatDateTime(row.appliedAt), ' ', muted(`(${relativeTime(row.appliedAt)})`)])),
    fact(`${siteName(row.portal)} status`, status),
    naukriFacts,
    fact('Stage', stageChip(row.stage, { manual: row.annotation?.stage != null })),
    fact('Run', row.runId ? el('span', { class: 'mono', text: row.runId }) : muted('Not from a run')),
    fact('Mode', row.dryRun === null ? muted(NO_VALUE) : row.dryRun ? 'Dry run' : 'Live'),
    // Where the application happens, as the search said: on the site itself (Indeed's "Easily apply") or on the company's site.
    fact('Applies', job.applyType === 'portal' ? `On ${siteName(row.portal)}` : job.applyType === 'company_site' ? 'On the company site' : muted('Not known')),
    fact('Salary', orMuted(job.salaryText ?? job.salary)),
    fact('Experience', orMuted(job.experienceText ?? job.experience)),
    fact('Work mode', orMuted(job.workMode)),
    fact('Employment type', orMuted(job.employmentType)),
    fact('Vacancies', count(job.vacancy)),
    fact('Views', count(job.viewCount)),
    fact('Applies', count(job.applyCount)),
  ]);
}

function skillsBlock(job, profileSkills) {
  const skills = [...(job.skills?.preferred ?? []), ...(job.skills?.other ?? [])];
  if (skills.length === 0) return muted('No skills were captured for this job.');
  const mine = new Set(profileSkills.map(keywordForm));
  const shared = skills.filter((skill) => mine.has(keywordForm(skill))).length;
  const hint = profileSkills.length === 0 ? 'Your profile lists no skills to compare with.' : `${shared} of ${skills.length} are also in your profile (highlighted).`;
  return [
    el('div', { class: 'chips' }, skills.map((skill) => (mine.has(keywordForm(skill)) ? chip(skill, { tone: 'accent', iconName: 'check', title: 'Also in your profile' }) : chip(skill)))),
    el('p', { class: 'hint', text: hint }),
  ];
}

/**
 * The AI's match of the resume against the job, for a job a run scored: the job's latest score, toned against your score
 * (`minScore`, AI_MATCH_MIN_SCORE, or null while it is not known), when it was made, whether it came from an earlier resume text,
 * its reason, and what the resume meets and misses. A run scores one posting of an opening, so a job with no score of its own
 * shows the score of another posting of its opening, as its Skipped row does, and says so (`match.from`).
 */
function aiMatchSection(match, minScore) {
  if (!match) return null;
  const items = [
    ...match.met.map((item) => chip(item, { tone: 'ok', iconName: 'check' })),
    ...match.gaps.map((item) => chip(item, { iconName: 'close' })),
  ];
  // A score read from an application record of before the scores were kept has no time.
  const made = parseTime(match.at);
  const when = Number.isNaN(made)
    ? muted('When it was made was not recorded.')
    : el('span', { class: 'muted', title: exactTime(match.at), text: `Scored ${relativeTime(match.at)}` });
  return section(
    'AI match',
    el('div', { class: 'cell' }, [scoreChip(match, minScore), when]),
    match.from ? el('p', { class: 'hint', text: 'Scored on another posting of this opening.' }) : null,
    match.stale
      ? el('p', { class: 'hint', text: 'Made from an earlier resume text. A run scores the job again from your resume as it is now the next time it meets the job.' })
      : null,
    el('p', { class: 'hint', text: match.summary }),
    items.length > 0 ? el('div', { class: 'chips', style: { marginTop: '8px' } }, items) : null,
    match.provider ? el('p', { class: 'hint' }, muted(`via ${match.provider}${match.model ? ` \u00b7 ${match.model}` : ''}`)) : null,
  );
}

const descriptionPath = (id) => `/api/applications/${encodeURIComponent(id)}/description`;

/**
 * The Job description section: the description kept when a run scored the job (data/job-descriptions), or, for a job with none
 * of its own, the one kept for the posting its score came from, which a line under it says (`from`). Closed at first. Opened,
 * it asks for the text once and shows it as plain text that wraps, so nothing in it (markup, a link) is ever more than text. The
 * section keeps what it has: the detail panel builds it once for each application it shows and puts the same one back whenever
 * the Overview is drawn again. `signal` is the panel's for this application: once it aborts (the panel closed, or shows another
 * application) the request is cancelled and the section writes nothing more.
 */
export function descriptionSection(applicationId, { signal } = {}) {
  const bodyId = uid('job-description');
  const toggle = el('button', { type: 'button', class: 'section__toggle', 'aria-expanded': 'false', 'aria-controls': bodyId }, [icon('chevron'), el('span', { text: 'Job description' })]);
  const body = el('div', { class: 'description', id: bodyId, hidden: true });
  let asked = false;

  function showKept(kept) {
    // A job the dashboard lists with no description kept answers with no text.
    if (typeof kept?.text !== 'string') {
      body.replaceChildren(el('p', { class: 'muted', text: 'No description is kept for this job.' }));
      return;
    }
    const at = parseTime(kept.at);
    body.replaceChildren(
      el('p', { class: 'hint description__kept', title: exactTime(kept.at) || undefined, text: Number.isNaN(at) ? 'Kept when a run scored the job' : `Kept ${relativeTime(kept.at)}` }),
      ...(kept.from ? [el('p', { class: 'hint description__kept', text: 'Scored on another posting of this opening.' })] : []),
      el('p', { class: 'excerpt description__text', text: kept.text }),
      el('p', { class: 'hint', text: 'Email addresses and phone numbers show as [email] and [phone] here. The Emails, Links, and Phones pages list the addresses, links, and phone numbers found in job descriptions.' }),
    );
  }

  async function ask() {
    body.setAttribute('aria-busy', 'true');
    body.replaceChildren(skeletonLines(4, { height: 14, gap: 8 }));
    try {
      const kept = await api.get(descriptionPath(applicationId), undefined, { signal });
      if (signal?.aborted) return;
      showKept(kept);
    } catch (error) {
      if (isAbort(error) || signal?.aborted) return;
      // The server's own words when it gave some (the kept file could not be read), else what went wrong on the way.
      const words = typeof error.data?.error === 'string' ? error.data.error : '';
      const message = words === '' ? error.message : words.charAt(0).toUpperCase() + words.slice(1) + '.';
      body.replaceChildren(errorCard({ title: 'Could not load the job description', message, onRetry: () => void ask() }));
    } finally {
      if (!signal?.aborted) body.removeAttribute('aria-busy');
    }
  }

  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    body.hidden = !open;
    // Asked once, the first time it is opened; a failure offers Retry in its place.
    if (open && !asked) {
      asked = true;
      void ask();
    }
  });

  return el('section', { class: 'section' }, [el('h3', { class: 'section__title' }, toggle), body]);
}

/**
 * The Overview tab: what the application is, how Naukri rates it, the AI's match (toned against the detail's `aiMinScore`,
 * AI_MATCH_MIN_SCORE), the skills against the profile, the description's first lines, and `description`, the job description
 * section the panel keeps for the application.
 */
export function overviewSection(detail, profileSkills, { description = null } = {}) {
  const { row, naukri, job } = detail;
  const minScore = Number.isInteger(detail.aiMinScore) ? detail.aiMinScore : null;
  const parts = MATCH_PARTS.flatMap(([key, label]) => {
    const value = naukri?.matching?.[key];
    if (value === null || value === undefined) return [];
    return [value ? chip(label, { tone: 'ok', iconName: 'check', title: `${label} matches your profile` }) : chip(label, { iconName: 'close', title: `${label} does not match` })];
  });
  const screenshot = detail.screenshotUrl?.startsWith('/screenshots/')
    ? section('Screenshot', el('a', { href: detail.screenshotUrl, target: '_blank', rel: 'noopener noreferrer' }, ['Failure screenshot ', icon('external')]))
    : null;
  return [
    kindNote(row),
    section('At a glance', factsList(detail)),
    parts.length > 0 ? section('Where the profile matches', el('div', { class: 'chips' }, parts)) : null,
    aiMatchSection(detail.match, minScore),
    section('Skills', skillsBlock(job, profileSkills)),
    section('Description (first lines)', job.descriptionExcerpt ? el('p', { class: 'excerpt', text: job.descriptionExcerpt }) : muted('No description was captured.')),
    description,
    screenshot,
  ];
}

const MAX_OPTIONS_SHOWN = 8;

function qaItem(item, onFlag) {
  const answer = item.answer.labels.length > 0 ? item.answer.labels.join(', ') : item.answer.text;
  const flag = el('button', { type: 'button', class: 'btn btn--sm qa__flag', 'aria-pressed': String(item.flaggedWrong), title: 'Mark this answer as wrong. The next run will not reuse it.' }, [icon('warning'), el('span', { text: 'Wrong' })]);
  const node = el('li', { class: ['qa', item.flaggedWrong && 'qa--flagged'] }, [
    el('div', { class: 'qa__question', text: item.text }),
    el('div', { class: 'qa__answer' }, answer ? answer : muted('No answer recorded')),
    el('div', { class: 'qa__meta' }, [
      sourceChip(item.source),
      item.provider
        ? el('span', { class: 'muted', title: item.model ? `Answered by ${item.provider} with the model ${item.model}` : `Answered by ${item.provider}`, text: `via ${item.provider}${item.model ? ` \u00b7 ${item.model}` : ''}` })
        : null,
      item.confidence === null ? null : el('span', { title: 'How sure the AI was', text: `Confidence ${percent(item.confidence)}` }),
      el('span', { title: exactTime(item.at), text: relativeTime(item.at) }),
      item.rejected ? chip('Naukri did not accept it', { tone: 'warn' }) : null,
      flag,
    ]),
  ]);
  flag.addEventListener('click', async () => {
    const wrong = flag.getAttribute('aria-pressed') !== 'true';
    flag.disabled = true;
    try {
      await onFlag(item, wrong);
      flag.setAttribute('aria-pressed', String(wrong));
      node.classList.toggle('qa--flagged', wrong);
    } catch {
      // `onFlag` has already said why, and the flag stays as it was.
    } finally {
      flag.disabled = false;
    }
  });
  return node;
}

/** The Questions and answers tab. `onFlag(item, wrong)` saves a flag and rejects when it could not. */
export function qaSection(detail, { onFlag }) {
  const { row, qa } = detail;
  const blocked = row.blockedBy;
  const stopped = blocked
    ? el('div', { class: 'callout' }, [
        el('strong', { text: 'Stopped at: ' }),
        blocked.text,
        blocked.options
          ? el('div', { class: 'chips', style: { marginTop: '8px' } }, [
              blocked.options.slice(0, MAX_OPTIONS_SHOWN).map((option) => chip(option)),
              blocked.options.length > MAX_OPTIONS_SHOWN ? chip(`+${blocked.options.length - MAX_OPTIONS_SHOWN} more`) : null,
            ])
          : null,
      ])
    : null;
  if (qa.length === 0 && !stopped) return el('p', { class: 'muted', text: 'No questions were asked.' });
  return [stopped, qa.length > 0 ? el('ul', { class: 'qa-list', style: { marginTop: stopped ? '16px' : '0' } }, qa.map((item) => qaItem(item, onFlag))) : null];
}

const FURTHEST = [
  [/reject|not shortlisted|not selected|not accepted|declined/i, 'close', 'danger'],
  [/\boffer\b|\bhired\b|interview|shortlist|contact|\baccepted\b/i, 'star', 'ok'],
  [/viewed/i, 'visibility', 'info'],
];

function siteIcon(labels) {
  for (const [pattern, name, tone] of FURTHEST) if (labels.some((label) => pattern.test(label))) return [name, tone];
  return ['check', null];
}

const BOT_ICONS = { Applied: ['check', 'ok'], Skipped: ['info', null], Failed: ['warning', 'danger'], 'Outcome unknown': ['warning', 'warn'] };

/**
 * Entries of one second are joined in one line: Naukri often stamps every status of an application with the same second. The
 * API lists the newest first and the entries of one second in reverse, so each earlier label goes in front.
 */
export function groupTimeline(items) {
  const groups = [];
  for (const item of items) {
    const second = Math.floor(parseTime(item.at) / 1000);
    const last = groups[groups.length - 1];
    if (item.kind === 'site' && last?.kind === 'site' && Number.isFinite(second) && last.second === second) last.labels.unshift(item.label);
    else groups.push({ kind: item.kind, at: item.at, second, labels: [item.label], detail: item.detail });
  }
  return groups;
}

/** The Timeline tab: what the tool did and what the site says happened, newest first. */
export function timelineSection(detail) {
  const site = siteName(detail.row.portal);
  const groups = groupTimeline(detail.timeline);
  if (groups.length === 0) return el('p', { class: 'muted', text: 'Nothing has been recorded for this application.' });
  return el(
    'ol',
    { class: 'timeline' },
    groups.map((group) => {
      const label = group.labels.join(', ');
      const base = group.kind === 'bot' ? group.labels[0].replace(/ \(dry run\)$/, '') : null;
      const [iconName, tone] = group.kind === 'bot' ? (BOT_ICONS[base] ?? ['info', null]) : siteIcon(group.labels);
      return el('li', { class: 'timeline__item' }, [
        el('span', { class: ['timeline__icon', tone && `timeline__icon--${tone}`] }, icon(iconName)),
        el('div', { style: { minWidth: 0 } }, [
          el('div', { class: 'timeline__label' }, [label, ' ', chip(group.kind === 'site' ? site : 'Tool', { className: 'chip--plain' })]),
          group.detail ? el('div', { class: 'timeline__detail', text: group.detail }) : null,
        ]),
        el('span', { class: 'timeline__time', title: exactTime(group.at), text: formatDateTime(group.at) || NO_VALUE }),
      ]);
    }),
  );
}
