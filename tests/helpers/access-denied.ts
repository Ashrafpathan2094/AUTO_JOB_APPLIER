/**
 * A stand-in for the page Naukri's edge serves to a browser it refuses (headless Chromium got it on every page when it was
 * tried live on 2026-10-26): a bare document titled "Access Denied" whose text says the browser has no permission to
 * access the page. Only those two phrases are known; the rest of the wording is made up. `extraBody` adds markup after the
 * text, so a test can show that nothing on the page is acted on.
 */
export function accessDeniedDocument(extraBody = ''): string {
  return (
    '<html><head><title>Access Denied</title></head><body><h1>Access Denied</h1>' +
    `You don't have permission to access "https://www.naukri.com/" on this server.${extraBody}</body></html>`
  );
}
