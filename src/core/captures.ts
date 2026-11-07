/**
 * What makes a copy of a page safe to keep: the captures the portals save when a step goes wrong, and the study scripts'
 * copies. Each portal and script takes these from here.
 */

/** Masks email addresses and Indian mobile numbers, so a capture holds no contact details. */
export function redact(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'candidate@example.com')
    .replace(/(?<!\d)(?:\+?91[-\s]?)?[6-9]\d{9}(?!\d)/g, '9999999999');
}

/**
 * Drops script blocks, hidden inputs, and reCAPTCHA's token field from an HTML capture: each can carry a token, and the tool
 * never keeps reCAPTCHA's.
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<input\b[^>]*type=["']?hidden["']?[^>]*>/gi, '')
    .replace(/<textarea\b[^>]*g-recaptcha-response[^>]*>[\s\S]*?<\/textarea>/gi, '');
}

/** Anything outside letters, digits, underscore, and hyphen becomes an underscore, so an id cannot add a path segment. */
export function safeFilePart(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_');
}
