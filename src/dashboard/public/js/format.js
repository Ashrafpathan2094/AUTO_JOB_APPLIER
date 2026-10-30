// Dates, numbers, and text for display. Every time the API returns is ISO 8601 in UTC and is shown in the browser's zone. Times
// written before the API made them ISO may still be "YYYY-MM-DD HH:mm:ss" local text, which is read as local time.

/** What a cell shows when it has no value: a muted en dash, never the words null or undefined. */
export const NO_VALUE = '\u2013';

const LOCAL_TEXT = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const DAY_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n) => String(n).padStart(2, '0');

/** Milliseconds since the epoch for a time as the API words it, or NaN when it is no time. */
export function parseTime(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value !== 'string' || value === '') return Number.NaN;
  const local = LOCAL_TEXT.exec(value);
  if (local) {
    const [, year, month, day, hour, minute, second] = local;
    return new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second ?? 0)).getTime();
  }
  return Date.parse(value);
}

const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const SHORT_DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const LONG_DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const WEEKDAY_DATE = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

/** The exact time, in the browser's zone, for a `title`. Empty when the value is no time. */
export function exactTime(value) {
  const time = parseTime(value);
  return Number.isNaN(time) ? '' : DATE_TIME.format(time);
}

const SHORT_TIME = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const LONG_TIME = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** A date and time in few characters: "30 Oct, 17:20", with the year when it is not this one. Empty when the value is no time. */
export function formatDateTime(value) {
  const time = parseTime(value);
  if (Number.isNaN(time)) return '';
  return (new Date(time).getFullYear() === new Date().getFullYear() ? SHORT_TIME : LONG_TIME).format(time);
}

/** The date alone: "12 Oct", with the year when it is not this one. */
export function shortDate(time) {
  const date = new Date(time);
  return (date.getFullYear() === new Date().getFullYear() ? SHORT_DATE : LONG_DATE).format(date);
}

/** "just now", "12 min ago", "3 h ago", "5 d ago", then the date. A time ahead of now reads "in 3 h". */
export function relativeTime(value, now = Date.now()) {
  const time = parseTime(value);
  if (Number.isNaN(time)) return NO_VALUE;
  const diff = now - time;
  const span = Math.abs(diff);
  if (span < 60_000) return 'just now';
  const minutes = Math.floor(span / 60_000);
  let label;
  if (minutes < 60) label = `${minutes} min`;
  else if (minutes < 60 * 24) label = `${Math.floor(minutes / 60)} h`;
  else if (minutes < 60 * 24 * 45) label = `${Math.floor(minutes / (60 * 24))} d`;
  else return shortDate(time);
  return diff >= 0 ? `${label} ago` : `in ${label}`;
}

// Calendar days ("YYYY-MM-DD") are kept as text and read as local dates, never as UTC midnight.

/** Today, or the given date, as "YYYY-MM-DD" in the browser's zone. */
export function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A calendar day as a local Date at midnight, or null when the text is not a day. */
export function parseDay(day) {
  const parts = typeof day === 'string' ? DAY_TEXT.exec(day) : null;
  if (parts === null) return null;
  const date = new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
  return Number.isNaN(date.getTime()) || dayKey(date) !== day ? null : date;
}

export function addDays(day, count) {
  const date = parseDay(day);
  if (date === null) return day;
  date.setDate(date.getDate() + count);
  return dayKey(date);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from, to) {
  const a = parseDay(from);
  const b = parseDay(to);
  if (a === null || b === null) return 0;
  const utc = (date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((utc(b) - utc(a)) / 86_400_000);
}

/** "30 Oct", with the year when it is not this one; "Fri 30 Oct" with `weekday`. */
export function formatDay(day, { weekday = false } = {}) {
  const date = parseDay(day);
  if (date === null) return NO_VALUE;
  if (weekday) return WEEKDAY_DATE.format(date);
  return (date.getFullYear() === new Date().getFullYear() ? SHORT_DATE : LONG_DATE).format(date);
}

/** "today", "tomorrow", "in 3 d", "yesterday", "2 d ago" for a calendar day. */
export function relativeDay(day, today = dayKey()) {
  const days = daysBetween(today, day);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 0 ? `in ${days} d` : `${-days} d ago`;
}

const NUMBER = new Intl.NumberFormat(undefined);

export function number(value) {
  return typeof value === 'number' && Number.isFinite(value) ? NUMBER.format(value) : NO_VALUE;
}

/** A fraction from 0 to 1 as a percentage: "40%", "12.3%". */
export function percent(fraction) {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return NO_VALUE;
  return `${NUMBER.format(Math.round(fraction * 1000) / 10)}%`;
}

/** "45 s", "3 min", "1 h 12 min". */
export function duration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return NO_VALUE;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
}

/** "1 application", "2 applications". */
export function plural(count, singular, pluralForm = `${singular}s`) {
  return `${number(count)} ${count === 1 ? singular : pluralForm}`;
}

/** The change since the previous period, as an up or down triangle and the size, or a muted zero. Null when there is nothing to compare with. */
export function deltaOf(current, previous) {
  if (typeof previous !== 'number' || !Number.isFinite(previous)) return null;
  const change = current - previous;
  if (change > 0) return { change, direction: 'up', text: `\u25B2 ${number(change)}` };
  if (change < 0) return { change, direction: 'down', text: `\u25BC ${number(-change)}` };
  return { change, direction: 'flat', text: `${NO_VALUE} 0` };
}

/** Up to two letters for a company: the first letters of its first two words, or the first two letters of a single word. */
export function initials(name) {
  const words = String(name ?? '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return Array.from(words[0]).slice(0, 2).join('');
  return Array.from(words[0])[0] + Array.from(words[1])[0];
}

/** "unanswered_question" as "Unanswered question". */
export function humanize(text) {
  const spaced = String(text ?? '')
    .replace(/[_-]+/g, ' ')
    .trim();
  return spaced === '' ? NO_VALUE : spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * A skill or searched keyword with its spelling variants folded together, the way the API folds them: lower case, everything
 * but letters and digits dropped, then trailing digits, a trailing "js", and a trailing "s" dropped. So "React.js", "ReactJS"
 * and "react" agree. C++ and C# are told apart from C first.
 */
export function keywordForm(text) {
  const letters = String(text ?? '')
    .toLowerCase()
    .replace(/c\+\+/g, 'cpp')
    .replace(/c#/g, 'csharp')
    .replace(/[^a-z0-9]/g, '');
  const folded = letters.replace(/\d+$/, '').replace(/js$/, '').replace(/s$/, '');
  return folded === '' ? letters : folded;
}

/** The text, or the empty-value dash when it is missing or blank. */
export function orDash(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : NO_VALUE;
}
