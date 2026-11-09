/** A title or company as compared: lower case, letters, digits, `+` and `#` kept (C++, C#), anything else one space. */
function normalized(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim();
}

/**
 * The key that ties one opening's postings together: its site, its title, and its company, compared without case, extra
 * spaces, or punctuation. Naukri lists one opening many times over, once per city or experience band, each under an id of
 * its own (Accenture's "Custom Software Engineer" came 78 times in two days, from 2026-10-26). The Skipped page shows such
 * postings as one job, and a company-site job's site is opened once per key.
 */
export function jobGroupKey(portal: string, title: string, company: string): string {
  return `${portal}|${normalized(title)}|${normalized(company)}`;
}
