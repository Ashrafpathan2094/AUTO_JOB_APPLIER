import type { IncomingMessage } from 'node:http';
import { ANNOTATION_STAGES, type Annotation, type AnnotationStage } from '../core/types';
import { MAX_TEMPLATE_FILE_CHARS } from '../email/template';
import { isCalendarDay } from './aggregate';

// Everything the dashboard writes comes through here. A request that changes data must say so with a header a browser page
// from another site cannot add without the dashboard's agreement, must be JSON, and must be small; every field is checked,
// trimmed, and cut to length before it reaches a file.

export type WriteResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });
const succeed = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

/** The value of the `X-Requested-With` header a request that writes must carry. */
export const WRITE_HEADER_VALUE = 'job-auto-applier';
export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_NOTE_CHARS = 4000;
export const MAX_TAG_CHARS = 32;
export const MAX_TAGS = 12;
export const MAX_ID_CHARS = 200;
/** The most answers one application can have flagged as wrong. */
export const MAX_FLAGGED_ANSWERS = 100;
/** The most addresses one request may name; the Emails page sends a longer list in parts. */
export const MAX_ADDRESSES = 100;
/** The longest address a body may name (the limit of an email address). */
export const MAX_ADDRESS_CHARS = 254;
/** The longest name, company, and role an address added by hand is kept with. */
export const MAX_ADDED_NAME_CHARS = 80;
export const MAX_ADDED_COMPANY_CHARS = 120;
export const MAX_ADDED_ROLE_CHARS = 160;
/**
 * The most a request saving the template may carry: its text and the text the page opened the file with, 10,000 characters each
 * as JSON writes them, six bytes at most each (a control character such as `\u001f`), so a template within its limit is never
 * refused for its size in bytes.
 */
export const MAX_TEMPLATE_BODY_BYTES = 128 * 1024;

/**
 * Reads the JSON body of a request that writes. In this order: the `X-Requested-With: job-auto-applier` header is there
 * (else 400), the content type is `application/json` (else 415), the body is at most 16 KB, or `maxBytes` (else 413), and it is
 * JSON (else 400). With `allowEmpty` a request with no body at all gives undefined.
 */
export function readWriteBody(req: IncomingMessage, options: { allowEmpty?: boolean; maxBytes?: number } = {}): Promise<WriteResult<unknown>> {
  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES;
  if (req.headers['x-requested-with'] !== WRITE_HEADER_VALUE) {
    return Promise.resolve(fail(400, 'the X-Requested-With header is required'));
  }
  const mediaType = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return Promise.resolve(fail(415, 'the content type must be application/json'));
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) return Promise.resolve(fail(413, 'the body is too large'));

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const settle = (result: WriteResult<unknown>) => {
      if (settled) return;
      settled = true;
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('close', onClose);
      // Whatever is still coming is read and dropped, so the answer can go out.
      req.resume();
      resolve(result);
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) settle(fail(413, 'the body is too large'));
      else chunks.push(chunk);
    };
    const onEnd = () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') {
        settle(options.allowEmpty ? succeed(undefined) : fail(400, 'the body must be JSON'));
        return;
      }
      try {
        settle(succeed(JSON.parse(text) as unknown));
      } catch {
        settle(fail(400, 'the body is not valid JSON'));
      }
    };
    const onError = () => settle(fail(400, 'the body could not be read'));
    // A connection that goes before the body ends must not leave the request waiting for ever.
    const onClose = () => settle(fail(400, 'the request was closed before its body ended'));
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('close', onClose);
  });
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Text cut to at most `max` characters (not UTF-16 units, so a character is never split). */
function capped(text: string, max: number): string {
  const characters = Array.from(text);
  return characters.length > max ? characters.slice(0, max).join('') : text;
}

// Control characters other than tab and newline, and the marks that reorder text (U+202A to U+202E, U+2066 to U+2069), are
// dropped from what is stored. The marks are written as code points here, so none of them sits in this file itself.
const REORDERING_MARKS = `${String.fromCharCode(0x202a)}-${String.fromCharCode(0x202e)}${String.fromCharCode(0x2066)}-${String.fromCharCode(0x2069)}`;
const CONTROLS = new RegExp(`[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f${REORDERING_MARKS}]`, 'g');

/** A note as stored: line ends as newlines, no control characters, trimmed, at most 4000 characters. Empty gives null. */
function cleanNote(text: string): string | null {
  const note = capped(text.replace(/\r\n?/g, '\n').replace(CONTROLS, '').trim(), MAX_NOTE_CHARS).trim();
  return note === '' ? null : note;
}

function cleanTags(value: unknown): WriteResult<string[] | null> {
  if (value === null) return succeed(null);
  if (!Array.isArray(value)) return fail(400, 'invalid tags');
  if (value.length > MAX_TAGS) return fail(400, `at most ${MAX_TAGS} tags`);
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') return fail(400, 'invalid tags');
    const tag = capped(item.replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim(), MAX_TAG_CHARS).trim();
    if (tag === '' || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  }
  return succeed(tags.length > 0 ? tags : null);
}

/** A name for a field in an error, when it is plain enough to print. */
const describeField = (name: string): string => (/^\w{1,40}$/.test(name) ? `"${name}"` : '');

/** `appliedByHand` is a switch; the route stores it as `appliedByHandAt`, the time it was turned on, or null when turned off. */
export type AnnotationPatch = Pick<Annotation, 'stage' | 'note' | 'tags' | 'followUpAt' | 'starred'> & { appliedByHand?: boolean; discarded?: boolean };

const ANNOTATION_FIELDS: ReadonlySet<string> = new Set(['stage', 'note', 'tags', 'followUpAt', 'starred', 'appliedByHand', 'discarded']);
const STAGES: readonly string[] = ANNOTATION_STAGES;

/**
 * Checks the body of an annotation change. Each of `stage`, `note`, `tags`, `followUpAt`, `starred`, and `appliedByHand` is
 * optional; one that is left out stays as it was and one set to null is cleared (`appliedByHand` takes true or false only).
 * Any other field, or a value that is not valid, is a 400.
 */
export function parseAnnotationBody(body: unknown): WriteResult<AnnotationPatch> {
  if (!isPlainObject(body)) return fail(400, 'the body must be a JSON object');
  for (const name of Object.keys(body)) {
    if (!ANNOTATION_FIELDS.has(name)) return fail(400, `unknown field ${describeField(name)}`.trim());
  }
  const patch: AnnotationPatch = {};

  if (Object.hasOwn(body, 'stage')) {
    const { stage } = body;
    if (stage !== null && !(typeof stage === 'string' && STAGES.includes(stage))) return fail(400, 'invalid stage');
    patch.stage = stage as AnnotationStage | null;
  }
  if (Object.hasOwn(body, 'note')) {
    const { note } = body;
    if (note !== null && typeof note !== 'string') return fail(400, 'invalid note');
    patch.note = note === null ? null : cleanNote(note);
  }
  if (Object.hasOwn(body, 'tags')) {
    const tags = cleanTags(body.tags);
    if (!tags.ok) return tags;
    patch.tags = tags.value;
  }
  if (Object.hasOwn(body, 'followUpAt')) {
    const { followUpAt } = body;
    if (followUpAt !== null && !(typeof followUpAt === 'string' && isCalendarDay(followUpAt))) return fail(400, 'invalid followUpAt');
    patch.followUpAt = followUpAt;
  }
  if (Object.hasOwn(body, 'starred')) {
    const { starred } = body;
    if (starred !== null && typeof starred !== 'boolean') return fail(400, 'invalid starred');
    patch.starred = starred;
  }
  if (Object.hasOwn(body, 'appliedByHand')) {
    const { appliedByHand } = body;
    if (typeof appliedByHand !== 'boolean') return fail(400, 'invalid appliedByHand');
    patch.appliedByHand = appliedByHand;
  }
  if (Object.hasOwn(body, 'discarded')) {
    const { discarded } = body;
    if (typeof discarded !== 'boolean') return fail(400, 'invalid discarded');
    patch.discarded = discarded;
  }
  if (patch.appliedByHand === true && patch.discarded === true) return fail(400, 'a job cannot be both applied by hand and discarded');
  if (Object.keys(patch).length === 0) return fail(400, 'no field to change');
  return succeed(patch);
}

/** The most jobs one batch annotation may name. */
export const MAX_BATCH_IDS = 500;
/**
 * The most a batch annotation body may carry: 500 ids of 200 characters each as JSON writes them (six bytes at most for a control
 * character), with quotes and commas, and room for the patch.
 */
export const MAX_BATCH_BODY_BYTES = 700 * 1024;

/** A batch change: the fields of an annotation patch except `note` and `tags`, with tags to add and to remove from each job's own list. */
export type BatchAnnotationPatch = Omit<AnnotationPatch, 'note' | 'tags'> & { addTags?: string[]; removeTags?: string[] };

export interface BatchAnnotationRequest {
  ids: string[];
  patch: BatchAnnotationPatch;
}

const BATCH_PATCH_FIELDS: ReadonlySet<string> = new Set(['stage', 'followUpAt', 'starred', 'appliedByHand', 'discarded', 'addTags', 'removeTags']);

/** One tag as cleanTags stores it: control characters and runs of spaces made one space, trimmed, cut to 32 characters. Empty when nothing is left. */
function oneTag(item: string): string {
  return capped(item.replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim(), MAX_TAG_CHARS).trim();
}

/** A list of tags to add or remove: up to 12 texts, cleaned as a tag is stored, doubles dropped. An empty list is left out by the caller. */
function tagListOf(value: unknown, name: string): WriteResult<string[]> {
  if (!Array.isArray(value)) return fail(400, `invalid ${name}`);
  if (value.length > MAX_TAGS) return fail(400, `at most ${MAX_TAGS} tags in ${name}`);
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') return fail(400, `invalid ${name}`);
    const tag = oneTag(item);
    if (tag === '' || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  }
  return succeed(tags);
}

/**
 * Checks the body of a batch annotation change: `{ ids: [1 to 500 job row ids], patch }`. The patch takes `stage`, `followUpAt`,
 * `starred`, `appliedByHand`, and `discarded` as the one-job route does, and `addTags` and `removeTags` (the route merges them
 * into each job's own tags). Any other field, an empty patch, or `appliedByHand` and `discarded` both true is a 400.
 */
export function parseBatchAnnotationBody(body: unknown): WriteResult<BatchAnnotationRequest> {
  if (!isPlainObject(body)) return fail(400, 'the body must be a JSON object');
  for (const name of Object.keys(body)) {
    if (name !== 'ids' && name !== 'patch') return fail(400, `unknown field ${describeField(name)}`.trim());
  }
  const { ids: rawIds, patch: rawPatch } = body;
  if (!Array.isArray(rawIds)) return fail(400, 'ids must be a list');
  if (rawIds.length === 0) return fail(400, 'no id given');
  if (rawIds.length > MAX_BATCH_IDS) return fail(400, `at most ${MAX_BATCH_IDS} ids a request`);
  const ids = new Set<string>();
  for (const id of rawIds) {
    if (!isId(id)) return fail(400, 'each id must be a short text');
    ids.add(id);
  }
  if (!isPlainObject(rawPatch)) return fail(400, 'patch must be a JSON object');
  for (const name of Object.keys(rawPatch)) {
    if (!BATCH_PATCH_FIELDS.has(name)) return fail(400, `unknown patch field ${describeField(name)}`.trim());
  }
  const patch: BatchAnnotationPatch = {};
  // The fields the one-job route checks, checked by it, so the two never disagree.
  const common: Record<string, unknown> = {};
  for (const name of ['stage', 'followUpAt', 'starred', 'appliedByHand', 'discarded']) {
    if (Object.hasOwn(rawPatch, name)) common[name] = rawPatch[name];
  }
  if (Object.keys(common).length > 0) {
    const checked = parseAnnotationBody(common);
    if (!checked.ok) return checked;
    Object.assign(patch, checked.value);
  }
  for (const name of ['addTags', 'removeTags'] as const) {
    if (!Object.hasOwn(rawPatch, name)) continue;
    const tags = tagListOf(rawPatch[name], name);
    if (!tags.ok) return tags;
    if (tags.value.length > 0) patch[name] = tags.value;
  }
  if (Object.keys(patch).length === 0) return fail(400, 'no field to change');
  return succeed({ ids: [...ids], patch });
}

export interface FlagRequest {
  applicationId: string;
  questionKey: string;
  wrong: boolean;
}

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= MAX_ID_CHARS;

/** Checks the body of a request to flag an answer as wrong, or to take the flag off: `applicationId`, `questionKey`, `wrong`. */
export function parseFlagBody(body: unknown): WriteResult<FlagRequest> {
  if (!isPlainObject(body)) return fail(400, 'the body must be a JSON object');
  for (const name of Object.keys(body)) {
    if (name !== 'applicationId' && name !== 'questionKey' && name !== 'wrong') return fail(400, `unknown field ${describeField(name)}`.trim());
  }
  const { applicationId, questionKey, wrong } = body;
  if (!isId(applicationId)) return fail(400, 'invalid applicationId');
  if (!isId(questionKey)) return fail(400, 'invalid questionKey');
  if (typeof wrong !== 'boolean') return fail(400, 'invalid wrong');
  return succeed({ applicationId, questionKey, wrong });
}

/**
 * The `addresses` of a body: a list of 1 to 100 texts, each at most 254 characters once trimmed, given back trimmed and in
 * lower case with doubles dropped. Whether each is an address at all is the emailing's to say, address by address.
 */
function addressesOf(value: unknown): WriteResult<string[]> {
  if (!Array.isArray(value)) return fail(400, 'addresses must be a list');
  if (value.length === 0) return fail(400, 'no address given');
  if (value.length > MAX_ADDRESSES) return fail(400, `at most ${MAX_ADDRESSES} addresses a request`);
  const addresses = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') return fail(400, 'each address must be a text');
    const address = item.trim().toLowerCase();
    if (address === '') return fail(400, 'an address is empty');
    if (Array.from(address).length > MAX_ADDRESS_CHARS) return fail(400, `an address is longer than ${MAX_ADDRESS_CHARS} characters`);
    addresses.add(address);
  }
  return succeed([...addresses]);
}

/** Checks a body that names addresses and nothing else: `{ "addresses": [...] }`. */
export function parseAddressesBody(body: unknown): WriteResult<{ addresses: string[] }> {
  if (!isPlainObject(body)) return fail(400, 'the body must be a JSON object');
  for (const name of Object.keys(body)) {
    if (name !== 'addresses') return fail(400, `unknown field ${describeField(name)}`.trim());
  }
  const addresses = addressesOf(body.addresses);
  if (!addresses.ok) return addresses;
  return succeed({ addresses: addresses.value });
}

/** One line of text as stored: control characters dropped, every run of spaces and line breaks made one space, trimmed, cut to `max`. */
function cleanLine(text: string, max: number): string {
  return capped(text.replace(CONTROLS, '').replace(/\s+/g, ' ').trim(), max).trim();
}

const ADD_FIELDS: ReadonlySet<string> = new Set(['addresses', 'name', 'company', 'role']);

/**
 * Checks the body of a request to add addresses by hand: `{ "addresses": [...], "name"?, "company"?, "role"? }`. The addresses
 * as parseAddressesBody reads them; the name (at most 80 characters), company (120), and role (160) each as one line, left out
 * when empty. A name goes with one address only.
 */
export function parseAddEmailsBody(body: unknown): WriteResult<{ addresses: string[]; name?: string; company?: string; role?: string }> {
  if (!isPlainObject(body)) return fail(400, 'the body must be a JSON object');
  for (const name of Object.keys(body)) {
    if (!ADD_FIELDS.has(name)) return fail(400, `unknown field ${describeField(name)}`.trim());
  }
  const addresses = addressesOf(body.addresses);
  if (!addresses.ok) return addresses;
  const details: { name?: string; company?: string; role?: string } = {};
  const limits = { name: MAX_ADDED_NAME_CHARS, company: MAX_ADDED_COMPANY_CHARS, role: MAX_ADDED_ROLE_CHARS } as const;
  for (const field of ['name', 'company', 'role'] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== 'string') return fail(400, `invalid ${field}`);
    const line = cleanLine(value, limits[field]);
    if (line !== '') details[field] = line;
  }
  if (details.name !== undefined && addresses.value.length > 1) return fail(400, 'a name goes with one address');
  return succeed({ addresses: addresses.value, ...details });
}

/** Checks the body of a request to remove addresses from the emailing, or to put them back: `{ "addresses": [...], "removed": true|false }`. */
export function parseRemoveBody(body: unknown): WriteResult<{ addresses: string[]; removed: boolean }> {
  if (!isPlainObject(body)) return fail(400, 'the body must be a JSON object');
  for (const name of Object.keys(body)) {
    if (name !== 'addresses' && name !== 'removed') return fail(400, `unknown field ${describeField(name)}`.trim());
  }
  const addresses = addressesOf(body.addresses);
  if (!addresses.ok) return addresses;
  if (typeof body.removed !== 'boolean') return fail(400, 'invalid removed');
  return succeed({ addresses: addresses.value, removed: body.removed });
}

/** The most numbers one WhatsApp request may name. */
export const MAX_NUMBERS = 200;
/** A number the messaging takes: a `+` and 8 to 15 digits, as the outbox keeps it. */
const NUMBER_VALUE = /^\+\d{8,15}$/;

/** The number a body names: trimmed, and a `+` with 8 to 15 digits, else undefined. */
export const messageNumberOf = (value: unknown): string | undefined => (typeof value === 'string' && NUMBER_VALUE.test(value.trim()) ? value.trim() : undefined);

/** The `numbers` of a body: a list of 1 to 200 numbers, each a `+` and 8 to 15 digits, with doubles dropped. */
function numbersOf(value: unknown): WriteResult<string[]> {
  if (!Array.isArray(value)) return fail(400, 'numbers must be a list');
  if (value.length === 0) return fail(400, 'no number given');
  if (value.length > MAX_NUMBERS) return fail(400, `at most ${MAX_NUMBERS} numbers a request`);
  const numbers = new Set<string>();
  for (const item of value) {
    const number = messageNumberOf(item);
    if (number === undefined) return fail(400, 'each number must be a + and 8 to 15 digits');
    numbers.add(number);
  }
  return succeed([...numbers]);
}

/** Checks the body of a request to remove numbers from the WhatsApp messaging, or to put them back: `{ "numbers": [...], "removed": true|false }`. */
export function parseRemoveNumbersBody(body: unknown): WriteResult<{ numbers: string[]; removed: boolean }> {
  if (!isPlainObject(body)) return fail(400, 'the body must be a JSON object');
  for (const name of Object.keys(body)) {
    if (name !== 'numbers' && name !== 'removed') return fail(400, `unknown field ${describeField(name)}`.trim());
  }
  const numbers = numbersOf(body.numbers);
  if (!numbers.ok) return numbers;
  if (typeof body.removed !== 'boolean') return fail(400, 'invalid removed');
  return succeed({ numbers: numbers.value, removed: body.removed });
}

/** Checks the body of a request to tick a written WhatsApp message in or out: `{ "number": ..., "send": true|false }`. */
export function parseNumberSendBody(body: unknown): WriteResult<{ number: string; send: boolean }> {
  if (!isPlainObject(body)) return fail(400, 'the body must be a JSON object');
  for (const name of Object.keys(body)) {
    if (name !== 'number' && name !== 'send') return fail(400, `unknown field ${describeField(name)}`.trim());
  }
  const number = messageNumberOf(body.number);
  if (number === undefined) return fail(400, 'the body must name a number: a + and 8 to 15 digits');
  if (typeof body.send !== 'boolean') return fail(400, 'send must be true or false');
  return succeed({ number, send: body.send });
}

/**
 * Checks the body of a request to save the template: `{ "text": ..., "opened"?: ... }` and nothing else (a path least of all:
 * the file is the one EMAIL_TEMPLATE_PATH names). The text is kept exactly as sent, its line breaks and spaces being the owner's
 * own, at most 10,000 characters (counted as a string's length) and with no NUL. `opened`, the text the page opened the file
 * with (null when there was no file), is at most as long; left out, the file is replaced whatever it holds.
 */
export function parseTemplateBody(body: unknown): WriteResult<{ text: string; opened?: string | null }> {
  if (!isPlainObject(body)) return fail(400, 'the body must be a JSON object');
  for (const name of Object.keys(body)) {
    if (name !== 'text' && name !== 'opened') return fail(400, `unknown field ${describeField(name)}`.trim());
  }
  const { text } = body;
  if (typeof text !== 'string') return fail(400, 'invalid text');
  if (text.length > MAX_TEMPLATE_FILE_CHARS) return fail(400, `the template is longer than ${MAX_TEMPLATE_FILE_CHARS} characters`);
  if (text.includes('\u0000')) return fail(400, 'the template holds a NUL character');
  if (!('opened' in body)) return succeed({ text });
  const { opened } = body;
  if (opened !== null && typeof opened !== 'string') return fail(400, 'invalid opened');
  if (typeof opened === 'string' && opened.length > MAX_TEMPLATE_FILE_CHARS) return fail(400, `the opened text is longer than ${MAX_TEMPLATE_FILE_CHARS} characters`);
  return succeed({ text, opened });
}
