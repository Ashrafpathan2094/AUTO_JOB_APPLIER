import { describe, expect, it } from 'vitest';
import { isAllowedRequest } from '../../../src/dashboard/request-guard';

describe('isAllowedRequest', () => {
  it('accepts the loopback names on the server port, in any letter case', () => {
    expect(isAllowedRequest({ host: '127.0.0.1:3000' }, 3000)).toBe(true);
    expect(isAllowedRequest({ host: 'LOCALHOST:3000' }, 3000)).toBe(true);
    expect(isAllowedRequest({ host: '[::1]:3000' }, 3000)).toBe(true);
  });

  it('rejects other names, other ports, a missing Host, and a socket with no port', () => {
    expect(isAllowedRequest({ host: 'evil.example:3000' }, 3000)).toBe(false);
    expect(isAllowedRequest({ host: '127.0.0.1:3001' }, 3000)).toBe(false);
    expect(isAllowedRequest({}, 3000)).toBe(false);
    expect(isAllowedRequest({ host: '127.0.0.1:3000' }, undefined)).toBe(false);
  });

  it('accepts the bare loopback names on port 80, where browsers omit the port', () => {
    expect(isAllowedRequest({ host: '127.0.0.1' }, 80)).toBe(true);
    expect(isAllowedRequest({ host: 'localhost:80' }, 80)).toBe(true);
    expect(isAllowedRequest({ host: '127.0.0.1' }, 3000)).toBe(false);
  });

  it('checks Origin when present: only http:// with a loopback host', () => {
    expect(isAllowedRequest({ host: 'localhost:3000', origin: 'http://localhost:3000' }, 3000)).toBe(true);
    expect(isAllowedRequest({ host: 'localhost:3000', origin: 'HTTP://LOCALHOST:3000' }, 3000)).toBe(true);
    expect(isAllowedRequest({ host: 'localhost:3000', origin: 'https://localhost:3000' }, 3000)).toBe(false);
    expect(isAllowedRequest({ host: 'localhost:3000', origin: 'http://evil.example' }, 3000)).toBe(false);
    expect(isAllowedRequest({ host: 'localhost:3000', origin: 'null' }, 3000)).toBe(false);
  });
});
