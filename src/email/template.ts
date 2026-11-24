import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { describeFailure } from '../core/failure-text';
import { cutSignOff } from './email-writer';

// The owner's own email for the addresses added by hand (profile/email-template.txt, copied from
// profile/email-template.example.txt, or written on the Emails page), written with no AI request. An address added by hand has
// no job description, so the template is what its email is made from, with the name, company, and role typed with it. It also
// writes to the addresses found in job descriptions when the AI cannot (not set up, or no provider answering), with the job's
// company and title and no name.
//
// The format: lines starting with "#" are notes and are never sent; the first line left is "Subject: ..."; the rest is the
// body. {name}, {company}, and {role} are filled from what was typed (for a found address, from its job, never a name);
// {company|your company} gives the words to use when there is nothing to fill one with. A sign-off written at the end is cut,
// as an AI's is: the tool adds its own sign-off and signature.

/** The template as written, its placeholders in. */
export interface EmailTemplate {
  subject: string;
  body: string;
}

export type TemplateRead = { ok: true; template: EmailTemplate } | { ok: false; problem: string };

/**
 * What a placeholder is filled from: the name, company, and role typed with an address added by hand, or a found address's job
 * company and title (a found address has no name).
 */
export type TemplateField = 'name' | 'company' | 'role';

/** The fields, in the order a missing one is named. */
export const TEMPLATE_FIELDS: readonly TemplateField[] = ['name', 'company', 'role'];
/** The longest template file the Emails page saves, notes and all, counted as the subject and body are (a string's length). */
export const MAX_TEMPLATE_FILE_CHARS = 10000;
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

/**
 * The template file at `path` as it is, for the Emails page to edit, and what it reads as (see loadTemplate). A missing file has
 * no text (`exists` false); one that is there but cannot be read has none either, and says why.
 */
export function readTemplateFile(path: string): { exists: boolean; text: string | null; read: TemplateRead } {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { exists: false, text: null, read: refuse(`no template yet: copy profile/email-template.example.txt to ${path} and write your email`) };
    return { exists: true, text: null, read: refuse(`the template could not be read (${code ?? describeFailure(err)})`) };
  }
  return { exists: true, text: raw, read: parseTemplate(raw) };
}

/** The template at `path`, read each time it is asked for; a missing file or one that cannot be read gives what to do. */
export function loadTemplate(path: string): TemplateRead {
  return readTemplateFile(path).read;
}

/** This process's saves so far, so two saves at once never share a temp file. */
let saves = 0;

/** Why a Save was refused because the file is no longer the text the Emails page opened: saving would replace an edit unseen. */
export const TEMPLATE_CHANGED =
  'the template file changed since you opened it (edited by hand, or saved from another tab): press Edit template to load it again, or Save again to replace it';

/** Thrown by saveTemplate when the file is not the text the page opened it with; nothing is written. */
export class TemplateChangedError extends Error {
  constructor() {
    super(TEMPLATE_CHANGED);
    this.name = 'TemplateChangedError';
  }
}

/** Two texts of the template as the same text, whatever their line endings; null (no file) is the same only as null. */
function sameText(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n');
}

/** The bytes of the file at `path`, or undefined when there is none. */
async function bytesOf(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/**
 * Writes `text` as the template at `path` (the Emails page's Save) and answers what it reads as. A text that cannot be used yet is
 * saved all the same, since the owner may be part way through; Write emails passes it by until it can be. The folder is made
 * when missing. The text is written beside the file under a name of this process and this save, then moved over it, so the
 * file is never half written. The file it replaces is kept beside it as `<path>.previous` (an older one replaced) only once the
 * new text is written, just before the move, and only when the text differs from it: a Save of the same text keeps the older
 * one, and a save that fails puts `.previous` back as it was. A text over MAX_TEMPLATE_FILE_CHARS characters, or holding a NUL,
 * is refused with an error and nothing is written. With `opened`, the text the page opened the file with (null: there was no
 * file), a file that is no longer that text (edited by hand, or saved from another tab, since) is refused with
 * TemplateChangedError and nothing is written; without it, the file is replaced whatever it holds.
 */
export async function saveTemplate(path: string, text: string, opened?: string | null): Promise<TemplateRead> {
  if (text.length > MAX_TEMPLATE_FILE_CHARS) throw new Error(`the template has ${text.length} characters, more than ${MAX_TEMPLATE_FILE_CHARS}`);
  if (text.includes('\u0000')) throw new Error('the template holds a NUL character');
  // The file's bytes, kept only when they differ from the text's: compared as bytes, so a file not saved as UTF-8, which reads
  // as text it does not hold, is still kept.
  const replaced = await bytesOf(path);
  if (opened !== undefined && !sameText(opened, replaced === undefined ? null : replaced.toString('utf8'))) throw new TemplateChangedError();
  await mkdir(dirname(path), { recursive: true });
  const previous = `${path}.previous`;
  const toKeep = replaced !== undefined && !replaced.equals(Buffer.from(text, 'utf8')) ? replaced : undefined;
  saves += 1;
  const temp = `${path}.${process.pid}-${saves}.tmp`;
  let moved = false;
  // What .previous held before this save (null: no file), once it is to be replaced, so a move that then fails can put it back.
  let earlier: Buffer | null | undefined;
  try {
    await writeFile(temp, text, 'utf8');
    if (toKeep !== undefined) {
      earlier = (await bytesOf(previous)) ?? null;
      await writeFile(previous, toKeep);
    }
    await rename(temp, path);
    moved = true;
  } catch (err) {
    if (earlier !== undefined) await putBack(previous, earlier);
    throw err;
  } finally {
    // A write or move that failed leaves no temp file behind.
    if (!moved) await rm(temp, { force: true }).catch(() => {});
  }
  return parseTemplate(text);
}

/** Puts `.previous` back as it was before a save that failed: its old bytes, or no file when there was none. */
async function putBack(previous: string, earlier: Buffer | null): Promise<void> {
  try {
    if (earlier === null) await rm(previous, { force: true });
    else await writeFile(previous, earlier);
  } catch {
    // The save's own failure is the one to report.
  }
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
