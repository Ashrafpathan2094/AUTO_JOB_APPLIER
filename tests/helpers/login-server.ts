import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll } from 'vitest';
import { NAUKRI_URLS } from '../../src/portals/naukri/selectors';

/**
 * A local stand-in for Naukri's login page, for tests that need a redirect to it. page.route does not see the target of a
 * redirect it fulfilled, so pointing that redirect at naukri.com would reach the real site. The local page keeps the login
 * path, which is what the portal looks for in the address.
 */
export function useLoginServer(): () => string {
  let server: Server | undefined;
  let url: string | undefined;
  beforeAll(async () => {
    const created = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html><body><p>Log in</p></body></html>');
    });
    server = created;
    await new Promise<void>((resolve) => created.listen(0, '127.0.0.1', () => resolve()));
    const { port } = created.address() as AddressInfo;
    url = `http://127.0.0.1:${port}${new URL(NAUKRI_URLS.login).pathname}`;
  });
  afterAll(async () => {
    const closing = server;
    if (!closing) return;
    closing.closeAllConnections();
    await new Promise<void>((resolve) => closing.close(() => resolve()));
  });
  return () => {
    if (!url) throw new Error('the login server is only available inside a test');
    return url;
  };
}
