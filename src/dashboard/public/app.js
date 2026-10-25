const $ = (selector) => document.querySelector(selector);

async function getJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

// Page data is always passed in as text or as a plain attribute value, never parsed as markup.
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
}

function errorText(err) {
  return err instanceof Error ? err.message : String(err);
}

// Each section has its own message element, so setting one never changes another.
const SECTIONS = {
  stats: { message: '#stats-error', label: 'statistics' },
  runs: { message: '#runs-error', label: 'runs' },
  applications: { message: '#applications-error', label: 'applications' },
};

function setMessage(section, text) {
  $(SECTIONS[section].message).textContent = text;
}

// Renders a section whose request has settled. A failed request, or a render that throws, shows in that section's message.
function settleSection(section, result, render) {
  try {
    if (result.status === 'rejected') throw result.reason;
    render(result.value);
    setMessage(section, '');
  } catch (err) {
    setMessage(section, `Could not load ${SECTIONS[section].label}: ${errorText(err)}`);
  }
}

function fmtWhen(iso) {
  return new Date(iso).toLocaleString();
}

function renderStats(stats) {
  const root = $('#stats');
  root.replaceChildren();
  const cards = [
    ['Jobs', stats.totals.all],
    ['Applied', stats.totals.applied],
    ['Skipped', stats.totals.skipped],
    ['Failed', stats.totals.failed],
    ['Questions answered', Object.values(stats.bySource).reduce((a, b) => a + b, 0)],
  ];
  for (const [label, value] of cards) {
    root.append(el('div', { class: 'stat' }, [el('div', { class: 'label', text: label }), el('div', { class: 'value', text: String(value) })]));
  }
}

// The bars are not readable by assistive technology, so the label carries the numbers.
function barSummary(byDay) {
  if (!byDay.length) return 'No applications yet';
  const days = byDay.map((d) => `${d.day} ${d.applied} applied ${d.skipped} skipped ${d.failed} failed`);
  return `Applications per day: ${days.join('; ')}`;
}

function renderBars(byDay) {
  const root = $('#bars');
  root.replaceChildren();
  root.setAttribute('aria-label', barSummary(byDay));
  const max = Math.max(1, ...byDay.map((d) => d.applied + d.skipped + d.failed));
  for (const day of byDay) {
    const bar = el('div', { class: 'bar', title: `${day.day}: ${day.applied} applied, ${day.skipped} skipped, ${day.failed} failed` });
    for (const status of ['applied', 'skipped', 'failed']) {
      if (!day[status]) continue;
      const seg = el('div', { class: `seg ${status}` });
      seg.style.height = `${(day[status] / max) * 100}%`;
      bar.append(seg);
    }
    bar.append(el('div', { class: 'day', text: day.day.slice(5) }));
    root.append(bar);
  }
  if (!byDay.length) root.append(el('p', { class: 'muted', text: 'No applications yet.' }));
  root.after(
    el('div', { class: 'legend' }, [
      el('span', { class: 'applied', text: 'applied' }),
      el('span', { class: 'skipped', text: 'skipped' }),
      el('span', { class: 'failed', text: 'failed' }),
    ]),
  );
  // Start at the right end, so today's bar is in view.
  root.scrollLeft = root.scrollWidth;
}

function renderProviders(stats) {
  const body = $('#providers tbody');
  body.replaceChildren();
  for (const p of stats.providers) {
    const cooling = p.cooldownUntil && new Date(p.cooldownUntil) > new Date() ? fmtWhen(p.cooldownUntil) : '-';
    // Own keys only, so a provider named like an Object.prototype member does not show an inherited value.
    const answers = Object.hasOwn(stats.byProvider, p.provider) ? stats.byProvider[p.provider] : 0;
    body.append(
      el('tr', {}, [
        el('td', { text: p.provider }),
        el('td', { text: String(p.calls) }),
        el('td', { text: String(p.successes) }),
        el('td', { text: String(p.rateLimits) }),
        el('td', { text: String(p.failures) }),
        el('td', { text: cooling }),
        el('td', { text: String(answers) }),
      ]),
    );
  }
  if (!stats.providers.length) body.append(el('tr', {}, [el('td', { colspan: '7', class: 'muted', text: 'No AI calls recorded yet.' })]));
  const sources = Object.entries(stats.bySource).map(([k, v]) => `${k}: ${v}`).join(', ');
  $('#sources').textContent = sources ? `Answers by source: ${sources}` : '';
}

function qaRow(records) {
  const dl = el('dl');
  for (const r of records) {
    const options = r.question.options ?? [];
    const answer = r.answer.text ?? (r.answer.optionIndexes ?? []).map((i) => options[i] ?? `#${i}`).join(', ');
    const src = r.answer.provider ? `${r.answer.source} (${r.answer.provider})` : r.answer.source;
    dl.append(el('dt', { text: r.question.text }), el('dd', {}, [document.createTextNode(`${answer} `), el('span', { class: 'src', text: src })]));
  }
  if (!records.length) dl.append(el('dt', { class: 'muted', text: 'No questions were asked.' }), el('dd'));
  return el('tr', { class: 'qa' }, [el('td', { colspan: '7' }, [dl])]);
}

// A failed load gets its own row class. It is not an open panel, so it never closes on a click.
function qaErrorRow(message) {
  return el('tr', { class: 'qa-error' }, [el('td', { colspan: '7', class: 'error', text: message })]);
}

// A click closes an open panel. After a failed load, the next click replaces the error row and retries.
async function toggleQa(row, button, id) {
  const next = row.nextElementSibling;
  if (next?.classList.contains('qa')) {
    next.remove();
    button.setAttribute('aria-expanded', 'false');
    return;
  }
  if (next?.classList.contains('qa-error')) next.remove();
  button.disabled = true;
  try {
    row.after(qaRow(await getJson(`/api/applications/${encodeURIComponent(id)}/qa`)));
    button.setAttribute('aria-expanded', 'true');
  } catch (err) {
    row.after(qaErrorRow(`Could not load questions: ${errorText(err)}`));
    button.setAttribute('aria-expanded', 'false');
  } finally {
    button.disabled = false;
  }
}

// Only https links become anchors. Any other value is shown as a plain dash.
function linkCell(url) {
  if (typeof url !== 'string' || !url.startsWith('https://')) return el('td', { text: '-' });
  return el('td', {}, [el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: 'open' })]);
}

function renderApplications(records) {
  const body = $('#applications tbody');
  body.replaceChildren();
  for (const r of records) {
    const shown = `${r.questionsAsked} shown`;
    const button = el('button', { type: 'button', class: 'link', 'aria-expanded': 'false', text: shown });
    // The name includes the job and the visible "N shown" text, so voice-control users can say what they see.
    button.setAttribute('aria-label', `Questions for ${r.job.title} at ${r.job.company}: ${shown}`);
    const row = el('tr', {}, [
      el('td', { text: fmtWhen(r.finishedAt) }),
      el('td', {}, [el('span', { class: `status ${r.status}`, text: r.status + (r.dryRun ? ' (dry)' : '') })]),
      el('td', { text: r.job.company }),
      el('td', { text: r.job.title }),
      el('td', { text: r.reason ?? '' }),
      el('td', {}, [button]),
      linkCell(r.job.url),
    ]);
    button.addEventListener('click', () => toggleQa(row, button, r.id));
    body.append(row);
  }
  if (!records.length) body.append(el('tr', {}, [el('td', { colspan: '7', class: 'muted', text: 'No applications match.' })]));
}

function renderRuns(runs) {
  const body = $('#runs tbody');
  body.replaceChildren();
  for (const run of runs) {
    body.append(
      el('tr', {}, [
        el('td', { text: run.runId }),
        el('td', { text: fmtWhen(run.startedAt) }),
        el('td', { text: run.dryRun ? 'dry run' : 'live' }),
        el('td', { text: String(run.applied) }),
        el('td', { text: String(run.skipped) }),
        el('td', { text: String(run.failed) }),
      ]),
    );
  }
}

let latestApplicationsRequest = 0;

// Only the newest request may change the table or its message, so a slow earlier reply cannot overwrite the current filters.
async function loadApplications() {
  const request = ++latestApplicationsRequest;
  try {
    const params = new URLSearchParams(new FormData($('#filters')));
    for (const [key, value] of [...params]) if (!value) params.delete(key);
    const records = await getJson(`/api/applications?${params}`);
    if (request !== latestApplicationsRequest) return;
    renderApplications(records);
    setMessage('applications', '');
  } catch (err) {
    if (request === latestApplicationsRequest) setMessage('applications', `Could not load applications: ${errorText(err)}`);
  }
}

// Stats and runs load together, and each renders or fails on its own. Applications follow.
async function load() {
  const [stats, runs] = await Promise.allSettled([getJson('/api/stats'), getJson('/api/runs')]);
  settleSection('stats', stats, (value) => {
    renderStats(value);
    renderBars(value.byDay);
    renderProviders(value);
  });
  settleSection('runs', runs, renderRuns);
  await loadApplications();
}

$('#filters').addEventListener('submit', (event) => {
  event.preventDefault();
  loadApplications();
});

load();
