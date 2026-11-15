// What the detail panel shows under its tabs, built from the detail the API returns: the facts and skills, the questions and
// answers, and the timeline. Everything is set as text.

import { el, icon } from '../dom.js';
import { exactTime, formatDateTime, keywordForm, NO_VALUE, number, parseTime, percent, plural, relativeTime } from '../format.js';
import { siteName } from '../sites.js';
import { chip, matchBar, sourceChip, stageChip, statusChip } from './chip.js';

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

/** The AI's match of the resume against the job, for a job the run scored: the score, its reason, and what the resume meets and misses. */
function aiMatchSection(match) {
  if (!match) return null;
  const items = [
    ...match.met.map((item) => chip(item, { tone: 'ok', iconName: 'check' })),
    ...match.gaps.map((item) => chip(item, { iconName: 'close' })),
  ];
  return section(
    'AI match',
    matchBar(match.score, 'The AI\u2019s score of your resume against this job'),
    el('p', { class: 'hint', text: match.summary }),
    items.length > 0 ? el('div', { class: 'chips', style: { marginTop: '8px' } }, items) : null,
    match.provider ? el('p', { class: 'hint' }, muted(`via ${match.provider}${match.model ? ` \u00b7 ${match.model}` : ''}`)) : null,
  );
}

/** The Overview tab: what the application is, how Naukri rates it, the AI's match, the skills against the profile, and the description. */
export function overviewSection(detail, profileSkills) {
  const { row, naukri, job } = detail;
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
    aiMatchSection(detail.match),
    section('Skills', skillsBlock(job, profileSkills)),
    section('Description', job.descriptionExcerpt ? el('p', { class: 'excerpt', text: job.descriptionExcerpt }) : muted('No description was captured.')),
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
