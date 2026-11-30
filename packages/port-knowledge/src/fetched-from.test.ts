import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { storableFetchUrl } from './records.js';

describe('storableFetchUrl (issue 631)', () => {
  const secret = () => randomBytes(6).toString('hex');

  it('drops the user and password from a fetched URL', () => {
    expect(storableFetchUrl(`https://bruker:${secret()}@kudos.dfo.no/files/a.pdf?id=7`)).toBe(
      'https://kudos.dfo.no/files/a.pdf?id=7',
    );
  });

  it('refuses a URL whose query holds a token-like parameter', () => {
    for (const param of [
      'token',
      'access_token',
      'sig',
      'X-Amz-Signature',
      'X-Amz-Credential',
      'api_key',
      'apikey',
      'code',
    ])
      expect(storableFetchUrl(`https://kudos.dfo.no/files/a.pdf?${param}=${secret()}`)).toBe(
        undefined,
      );
  });

  it('drops the fragment from a fetched URL', () => {
    expect(storableFetchUrl(`https://kudos.dfo.no/pdf/a.pdf#access_token=${secret()}`)).toBe(
      'https://kudos.dfo.no/pdf/a.pdf',
    );
    expect(storableFetchUrl('https://kudos.dfo.no/pdf/a.pdf?id=7#page=1')).toBe(
      'https://kudos.dfo.no/pdf/a.pdf?id=7',
    );
  });

  it('keeps a plain URL as it is, and refuses one that is no http URL', () => {
    expect(storableFetchUrl('https://kudos.dfo.no/pdf/abc.pdf?page=2')).toBe(
      'https://kudos.dfo.no/pdf/abc.pdf?page=2',
    );
    expect(storableFetchUrl('file:///etc/passwd')).toBe(undefined);
    expect(storableFetchUrl('ikke en url')).toBe(undefined);
  });
});
