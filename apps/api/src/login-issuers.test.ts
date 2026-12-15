import { describe, expect, it } from 'vitest';
import { InMemoryClients, type IdentityTestDataInput } from '@genai/identity';
import { clientRegistry } from './frontends.js';
import { loginIssuers } from './login-issuers.js';

const options = (env: Record<string, string | undefined>) => ({
  env,
  port: 8123,
  audience: 'digdir:genai',
  testData: { organisations: [], persons: [] } as unknown as IdentityTestDataInput,
  registeredClients: clientRegistry(new InMemoryClients()),
});

describe('login issuers', () => {
  it('dev mode mounts the mock login', async () => {
    const { trusted, mock } = await loginIssuers(options({ GENAI_DEV_MODE: 'true' }));
    expect(mock).toBeDefined();
    expect(trusted).toEqual([
      expect.objectContaining({
        kind: 'ansattporten',
        issuer: 'http://localhost:8123/mock/ansattporten',
      }),
    ]);
  });

  it('never mounts the mock login without dev mode', async () => {
    const { trusted, mock } = await loginIssuers(options({}));
    expect(mock).toBeUndefined();
    expect(trusted).toEqual([]);
  });

  it('trusts the real Ansattporten instead of the mock when its issuer is set, even in dev mode', async () => {
    const { trusted, mock } = await loginIssuers(
      options({ GENAI_DEV_MODE: 'true', ANSATTPORTEN_ISSUER: 'https://ansattporten.no' }),
    );
    expect(mock).toBeUndefined();
    expect(trusted).toEqual([
      expect.objectContaining({ kind: 'ansattporten', issuer: 'https://ansattporten.no' }),
    ]);
  });

  it('accepts employee logins from the real Ansattporten only through EMPLOYEE_CLIENT_IDS', async () => {
    const { trusted } = await loginIssuers(
      options({
        ANSATTPORTEN_ISSUER: 'https://ansattporten.no',
        EMPLOYEE_CLIENT_IDS: ' genki-portal , genki-console ',
      }),
    );
    expect(trusted).toEqual([
      expect.objectContaining({ trustedClients: ['genki-portal', 'genki-console'] }),
    ]);
  });

  it('accepts no employee login from the real Ansattporten when no client is trusted', async () => {
    const { trusted } = await loginIssuers(
      options({ GENAI_DEV_MODE: 'true', ANSATTPORTEN_ISSUER: 'https://ansattporten.no' }),
    );
    expect(trusted).toEqual([expect.objectContaining({ trustedClients: [] })]);
  });

  it('reports the login keys it cannot fetch, with the issuer and the answer', async () => {
    const reported: Record<string, unknown>[] = [];
    const { trusted } = await loginIssuers({
      ...options({ ANSATTPORTEN_ISSUER: 'https://ansattporten.no' }),
      fetch: async () => new Response('down', { status: 503 }),
      onKeysNotFetched: (fields) => reported.push(fields),
    });
    const keys = trusted[0]?.keys as (header: object, token: object) => Promise<unknown>;
    await expect(keys({ alg: 'RS256' }, {})).rejects.toThrow('503');
    expect(reported).toEqual([
      { issuer: 'https://ansattporten.no', uri: 'https://ansattporten.no/jwks.json', status: 503 },
    ]);
  });

  it('reports login keys that cannot be reached at all', async () => {
    const reported: Record<string, unknown>[] = [];
    const { trusted } = await loginIssuers({
      ...options({ ANSATTPORTEN_ISSUER: 'https://ansattporten.no' }),
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
      onKeysNotFetched: (fields) => reported.push(fields),
    });
    const keys = trusted[0]?.keys as (header: object, token: object) => Promise<unknown>;
    await expect(keys({ alg: 'RS256' }, {})).rejects.toThrow('fetch failed');
    expect(reported).toEqual([
      {
        issuer: 'https://ansattporten.no',
        uri: 'https://ansattporten.no/jwks.json',
        error: 'TypeError: fetch failed',
      },
    ]);
  });

  it('trusts every real issuer for RS256, ML-DSA-65 and ML-DSA-87 unless its signing algorithms are set', async () => {
    const real = {
      ANSATTPORTEN_ISSUER: 'https://ansattporten.no',
      MASKINPORTEN_ISSUER: 'https://maskinporten.no/',
      MASKINPORTEN_JWKS_URI: 'https://maskinporten.no/jwk',
    };
    const all = ['RS256', 'ML-DSA-65', 'ML-DSA-87'];
    expect((await loginIssuers(options(real))).trusted).toEqual([
      expect.objectContaining({ kind: 'ansattporten', algorithms: all }),
      expect.objectContaining({ kind: 'maskinporten', algorithms: all }),
    ]);
    const { trusted } = await loginIssuers(
      options({
        ...real,
        ANSATTPORTEN_SIGNING_ALGORITHMS: 'ML-DSA-65,RS256',
        MASKINPORTEN_SIGNING_ALGORITHMS: 'ML-DSA-87',
      }),
    );
    expect(trusted).toEqual([
      expect.objectContaining({ kind: 'ansattporten', algorithms: ['ML-DSA-65', 'RS256'] }),
      expect.objectContaining({ kind: 'maskinporten', algorithms: ['ML-DSA-87'] }),
    ]);
  });

  it('rejects RS256 from an issuer once its classical signatures are retired', async () => {
    const { trusted } = await loginIssuers(
      options({
        ANSATTPORTEN_ISSUER: 'https://ansattporten.no',
        ANSATTPORTEN_RETIRE_CLASSICAL_SIGNATURES: 'true',
      }),
    );
    expect(trusted).toEqual([
      expect.objectContaining({ kind: 'ansattporten', algorithms: ['ML-DSA-65', 'ML-DSA-87'] }),
    ]);
  });

  it('refuses to start when an issuer lists none or an HMAC algorithm', async () => {
    await expect(
      loginIssuers(
        options({
          ANSATTPORTEN_ISSUER: 'https://ansattporten.no',
          ANSATTPORTEN_SIGNING_ALGORITHMS: 'RS256,HS256',
        }),
      ),
    ).rejects.toThrow(/ANSATTPORTEN_SIGNING_ALGORITHMS/);
  });

  it('the dev mock publishes an ML-DSA-87 key by default', async () => {
    const { mock } = await loginIssuers(options({ GENAI_DEV_MODE: 'true' }));
    const jwks = (await (await mock?.app.request('/jwks.json'))?.json()) as {
      keys: { kty: string; alg: string }[];
    };
    expect(jwks.keys).toEqual([expect.objectContaining({ kty: 'AKP', alg: 'ML-DSA-87' })]);
  });

  it('the dev mock publishes a key for the first Ansattporten signing algorithm when ML-DSA-87 is not listed', async () => {
    const { mock } = await loginIssuers(
      options({ GENAI_DEV_MODE: 'true', ANSATTPORTEN_SIGNING_ALGORITHMS: 'ML-DSA-65' }),
    );
    const jwks = (await (await mock?.app.request('/jwks.json'))?.json()) as {
      keys: { kty: string; alg: string }[];
    };
    expect(jwks.keys).toEqual([expect.objectContaining({ kty: 'AKP', alg: 'ML-DSA-65' })]);
  });
});
