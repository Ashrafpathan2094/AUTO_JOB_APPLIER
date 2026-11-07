const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const PHONE_NUMBER = /\+?\d(?:[\s().-]{0,2}\d){9,}/g;

/**
 * Text with anything that looks like an email address or a phone number (ten digits or more) replaced, for text that may hold
 * someone's contact details: an answer the tool gave, a job posting, or the owner's resume before it goes to an AI provider.
 */
export function redactContacts(text: string): string {
  return text.replace(EMAIL_ADDRESS, '[email]').replace(PHONE_NUMBER, '[phone]');
}

/** True when the text holds anything that looks like an email address or a phone number, as redactContacts would replace. */
export function hasContactDetails(text: string): boolean {
  return new RegExp(EMAIL_ADDRESS.source).test(text) || new RegExp(PHONE_NUMBER.source).test(text);
}
