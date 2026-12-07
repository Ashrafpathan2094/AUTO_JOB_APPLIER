import { readFileSync } from 'node:fs';
import { redactContacts } from '../core/contacts';
import type { Logger } from '../core/logger';

// The owner's resume as a filled text file (profile/resume.txt, made from profile/resume.template.txt). The AI reads it when it
// answers a screening question, and the guesses and the dashboard take the total years, skills, title, and summary from it.
//
// The format: lines starting with ">" are instructions and are never read; "## Name" starts a section; "Label: value" is a field;
// "- item" is a list item, under the field or section before it. Only the part between the START and END lines is read, when
// they are there, so an AI's words around a filled template are left out.

const START_LINE = /^-{2,}\s*start of resume\s*-{2,}$/i;
const END_LINE = /^-{2,}\s*end of resume\s*-{2,}$/i;
/** Fields whose values are contact details: dropped before the text goes to any AI provider. */
const CONTACT_LABEL = /^(e-?mail|phone|mobile|contact|whatsapp|address)\b/i;
/** Values that mean the field was left open, and the brackets an AI may leave around a placeholder. */
const OPEN_VALUE = /^(not specified|not mentioned|not available|unknown|n\/?a|tbd|\?+|-+|–|—)$|^\[.*\]$/i;
const FIELD = /^([^:]{1,80}?):(?:\s+(.*))?$/;
const BULLET = /^\s*[-*•]\s*(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.+?)\s*#*\s*$/;
/**
 * A chat's reply pasted with its markdown escapes kept: a backslash before punctuation ("\##", "\>", "\-", "\:"), and one
 * ending a line as a hard line break. Read as written, "\## Skills" is plain text, "\> ..." is an instruction the AI gets,
 * and "\- React: 3 years" is a field named "\- React" rather than a skill. The escapes are removed before anything is read.
 */
const MARKDOWN_ESCAPE = /\\([\\`*_{}[\]()#+\-.!>:@~|])/g;
const TRAILING_BACKSLASH = /\\$/gm;
/** How many filled fields a resume needs before it is read instead of the profile. */
const MIN_FILLED = 5;
const MAX_SKILLS = 200;
const MAX_SKILL_CHARS = 60;

export interface ResumeText {
  /** The resume as the AI is given it: the filled fields only, grouped by section, with contact details removed. */
  text: string;
  totalYears?: number;
  currentTitle?: string;
  summary?: string;
  /** The skills listed under the Skills section, by name. */
  skills: string[];
  /** How many fields and list items hold a value. */
  filled: number;
}

const isOpen = (value: string): boolean => value === '' || OPEN_VALUE.test(value);

/** "React: 3 years", "React (3 years)", or "React - 3 years" gives "React". */
function skillName(item: string): string {
  return item.split(/:|\(| - | – /, 1)[0].trim().slice(0, MAX_SKILL_CHARS);
}

/** Reads a filled resume text. Nothing here fails: text that is not in the format gives a resume with few or no fields. */
export function parseResumeText(raw: string): ResumeText {
  const all = raw.replace(/\r\n?/g, '\n').replace(MARKDOWN_ESCAPE, '$1').replace(TRAILING_BACKSLASH, '').split('\n');
  const start = all.findIndex((line) => START_LINE.test(line.trim()));
  const endFrom = start === -1 ? 0 : start + 1;
  const endOffset = all.slice(endFrom).findIndex((line) => END_LINE.test(line.trim()));
  const lines = all.slice(endFrom, endOffset === -1 ? all.length : endFrom + endOffset);

  const sections: Array<{ heading: string | null; lines: string[] }> = [{ heading: null, lines: [] }];
  const skills: string[] = [];
  let totalYears: number | undefined;
  let currentTitle: string | undefined;
  let summary: string | undefined;
  let filled = 0;
  // A field with no value of its own is kept only when list items or more lines follow it ("What you did:" and its points).
  let pending: string | null = null;
  // The field that more lines continue, and whether its lines are dropped (a contact detail).
  let open: { name: string; dropped: boolean } | null = null;
  // A blank line in the file: one is kept before the next line of the same section, so repeated blocks (two jobs) stay apart.
  let blank = false;

  const current = () => sections[sections.length - 1];
  const keep = (line: string) => {
    if (blank && current().lines.length > 0) current().lines.push('');
    blank = false;
    if (pending !== null) current().lines.push(pending);
    pending = null;
    current().lines.push(line);
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*>/.test(line) || /^\s*```/.test(line)) continue;
    if (line.trim() === '') {
      open = null;
      blank = true;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      sections.push({ heading: heading[1], lines: [] });
      pending = null;
      open = null;
      blank = false;
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      const item = bullet[1].trim();
      if (isOpen(item) || open?.dropped) continue;
      keep('- ' + item);
      filled += 1;
      if (/^skills?\b/i.test(current().heading ?? '') && skills.length < MAX_SKILLS) {
        const name = skillName(item);
        if (name !== '' && !skills.includes(name)) skills.push(name);
      }
      continue;
    }
    const field = FIELD.exec(line);
    if (field && !/^https?$/i.test(field[1].trim())) {
      const name = field[1].trim();
      const value = (field[2] ?? '').trim();
      pending = null;
      if (CONTACT_LABEL.test(name)) {
        open = { name, dropped: true };
        continue;
      }
      open = { name, dropped: false };
      if (isOpen(value)) {
        pending = name + ':';
        continue;
      }
      keep(name + ': ' + value);
      filled += 1;
      if (/^total experience\b/i.test(name)) {
        const years = Number.parseFloat(/\d+(?:\.\d+)?/.exec(value)?.[0] ?? '');
        if (Number.isFinite(years)) totalYears = years;
      } else if (/^current (job )?(title|role)\b/i.test(name)) {
        currentTitle = value;
      } else if (/^summary\b/i.test(name)) {
        summary = value;
      }
      continue;
    }
    // A line that goes on from the field above it, or plain text under a section.
    if (open?.dropped) continue;
    keep(line.trim());
    if (open !== null && /^summary\b/i.test(open.name)) summary = summary === undefined ? line.trim() : `${summary} ${line.trim()}`;
  }

  const out: string[] = [];
  for (const section of sections) {
    if (section.lines.length === 0) continue;
    if (out.length > 0) out.push('');
    if (section.heading !== null) out.push(`## ${section.heading}`);
    out.push(...section.lines);
  }
  return {
    text: redactContacts(out.join('\n')).trim(),
    totalYears,
    currentTitle: currentTitle === undefined ? undefined : redactContacts(currentTitle),
    summary: summary === undefined ? undefined : redactContacts(summary),
    skills,
    filled,
  };
}

/**
 * The owner's resume text, or undefined when the file is missing, cannot be read, or holds fewer than five filled fields: then
 * the profile is read instead. A problem other than a missing file is logged.
 */
export function loadResumeText(path: string, log?: Logger): ResumeText | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') log?.warn(`resume: could not read ${path} (${code ?? (err instanceof Error ? err.message : String(err))}), the AI reads the profile instead`);
    return undefined;
  }
  const resume = parseResumeText(raw);
  if (resume.filled < MIN_FILLED) {
    log?.warn(`resume: ${path} has ${resume.filled} filled fields, too few to use, so the AI reads the profile instead`);
    return undefined;
  }
  return resume;
}
