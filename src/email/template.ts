import { readFileSync } from 'node:fs';
import { describeFailure } from '../core/failure-text';
import { cutSignOff } from './email-writer';

// The owner's own email for the addresses added by hand (profile/email-template.txt, copied from
// profile/email-template.example.txt), written with no AI request. An address added by hand has no job description, so the
// template is what its email is made from, with the name, company, and role typed with it.
//
// The format: lines starting with "#" are notes and are never sent; the first line left is "Subject: ..."; the rest is the
// body. {name}, {company}, and {role} are filled from what was typed; {company|your company} gives the words to use when
// nothing was. A sign-off written at the end is cut, as an AI's is: the tool adds its own sign-off and signature.

/** The template as written, its placeholders in. */
export interface EmailTemplate {
  subject: string;
  body: string;
}

export type TemplateRead = { ok: true; template: EmailTemplate } | { ok: false; problem: string };

/** What a placeholder is filled from: the name, company, and role typed with an address. */
export type TemplateField = 'name' | 'company' | 'role';

/** The fields, in the order a missing one is named. */
export const TEMPLATE_FIELDS: readonly TemplateField[] = ['name', 'company', 'role'];
const MAX_SUBJECT_CHARS = 150;
const MAX_BODY_CHARS = 5000;
const SUBJECT_LINE = /^subject:/i;
/** A placeholder: one of the three fields, and after a bar the words to use when it has no value (no brace, bar, or line break in them). */
const PLACEHOLDER = /\{(name|company|role)(?:\|([^{}|\n]*))?\}/g;
/** Anything in braces on one line, a placeholder or not: the word before any bar must be one of the three. */
const BRACED = /\{([^{}\n]*)\}/g;
/** A part in square brackets, on one line or over several: the example's words still to be replaced. */
const SQUARE_PART = /\[[^\]]*\]/;

const refuse = (problem: string): TemplateRead => ({ ok: false, problem });

/** Drops the blank lines at the end of `lines`. */
function trimEnd(lines: string[]): string[] {
  const kept = [...lines];
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
  return kept;
}

/**
 * Reads a template's text: the subject and the body as written, or the first problem that keeps it from being used (text not
 * read as UTF-8, no "Subject:" line first, an empty or too long subject or body, a braced word that is no placeholder, a stray
 * brace, or a part still in square brackets).
 */
export function parseTemplate(raw: string): TemplateRead {
  // A file saved in another encoding, read as UTF-8, holds U+FFFD where a Windows-1252 character such as a curly quote was, or
  // a NUL beside every letter of UTF-16: either would go into the email as it is, or fail a later check for the wrong reason.
  if (raw.includes('\uFFFD') || raw.includes('\u0000')) return refuse('the template is not saved as UTF-8: save it as UTF-8 and press Write emails again');
  // A byte order mark (some editors write one) would hide a first note's "#" or the "Subject:" line.
  const lines = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => !line.startsWith('#'))
    .map((line) => line.replace(/\s+$/, ''));
  const at = lines.findIndex((line) => line.trim() !== '');
  if (at < 0 || !SUBJECT_LINE.test(lines[at].trim())) return refuse('the first line must be "Subject: ..."');
  const subject = lines[at].trim().replace(SUBJECT_LINE, '').trim();
  if (subject === '') return refuse('the subject is empty');
  if (subject.length > MAX_SUBJECT_CHARS) return refuse(`the subject has ${subject.length} characters, more than ${MAX_SUBJECT_CHARS}`);
  const rest = lines.slice(at + 1);
  const first = rest.findIndex((line) => line.trim() !== '');
  const body = trimEnd(cutSignOff(trimEnd(first < 0 ? [] : rest.slice(first))))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  if (body === '') return refuse('the body is empty');
  if (body.length > MAX_BODY_CHARS) return refuse(`the body has ${body.length} characters, more than ${MAX_BODY_CHARS}`);
  const text = `${subject}\n${body}`;
  for (const [, inside] of text.matchAll(BRACED)) {
    const word = inside.split('|', 1)[0];
    if (!(TEMPLATE_FIELDS as readonly string[]).includes(word)) return refuse(`{${word}} is not a placeholder: use {name}, {company}, or {role}`);
  }
  if (/[{}]/.test(text.replace(PLACEHOLDER, ''))) return refuse('a { or } that is not part of a placeholder');
  if (SQUARE_PART.test(text)) return refuse('a part in [square brackets] is still to be replaced with your own words');
  return { ok: true, template: { subject, body } };
}

/** The template at `path`, read each time it is asked for; a missing file or one that cannot be read gives what to do. */
export function loadTemplate(path: string): TemplateRead {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return refuse(`no template yet: copy profile/email-template.example.txt to ${path} and write your email`);
    return refuse(`the template could not be read (${code ?? describeFailure(err)})`);
  }
  return parseTemplate(raw);
}

/** A detail given: one typed and not blank. */
const given = (value: string | undefined): value is string => value !== undefined && value.trim() !== '';

/**
 * The fields the template asks for that `values` lacks and no fallback words cover, each once, in the order name, company,
 * role: an address with any of them gets no email.
 */
export function missingFields(template: EmailTemplate, values: Partial<Record<TemplateField, string>>): TemplateField[] {
  const missing = new Set<string>();
  for (const [, field, fallback] of `${template.subject}\n${template.body}`.matchAll(PLACEHOLDER)) {
    if (fallback === undefined && !given(values[field as TemplateField])) missing.add(field);
  }
  return TEMPLATE_FIELDS.filter((field) => missing.has(field));
}

/**
 * The email for one address: each placeholder filled with its value when one is given, else its fallback words. A value is
 * used as typed, a brace in it too (it is never read as a placeholder). With a detail missing (see missingFields), no email.
 * Nor is there one when the email filled in cannot be sent (`problem`): empty fallback words can leave a subject or body with
 * nothing in it, and long typed details can take one past what the template itself is held to.
 */
export function renderTemplate(
  template: EmailTemplate,
  values: Partial<Record<TemplateField, string>>,
): { ok: true; subject: string; body: string } | { ok: false; missing: TemplateField[] } | { ok: false; problem: string } {
  const missing = missingFields(template, values);
  if (missing.length > 0) return { ok: false, missing };
  const fill = (text: string): string =>
    text.replace(PLACEHOLDER, (_placeholder, field: TemplateField, fallback: string | undefined) => {
      const value = values[field];
      return given(value) ? value : (fallback ?? '');
    });
  // The subject is kept trimmed: a placeholder at its start or end filled with empty fallback words (`{role|} at Acme`) would
  // leave a space there, and the checks below are of the subject as it is sent.
  const subject = fill(template.subject).trim();
  const body = fill(template.body);
  if (subject === '') return { ok: false, problem: 'the subject would be empty' };
  if (subject.length > MAX_SUBJECT_CHARS) return { ok: false, problem: `the subject would have ${subject.length} characters, more than ${MAX_SUBJECT_CHARS}` };
  if (body.trim() === '') return { ok: false, problem: 'the body would be empty' };
  if (body.length > MAX_BODY_CHARS) return { ok: false, problem: `the body would have ${body.length} characters, more than ${MAX_BODY_CHARS}` };
  return { ok: true, subject, body };
}
