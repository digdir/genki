import { createHmac } from 'node:crypto';
import { createSigningKey, type SigningAlgorithm, type SigningKey } from '@genai/identity';
import { SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createOidc } from './oidc.js';

const ISSUER = 'https://login.test';
const CLIENT = 'hosted-client';

let rsa: SigningKey;
let mlDsa: SigningKey;

beforeAll(async () => {
  rsa = await createSigningKey('oidc-rsa');
  mlDsa = await createSigningKey('oidc-ml-dsa', 'ML-DSA-65');
});

const issuerAnswering = (advertised: string[] | undefined): typeof fetch =>
  (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/.well-known/openid-configuration'))
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        ...(advertised ? { id_token_signing_alg_values_supported: advertised } : {}),
      });
    if (url === `${ISSUER}/jwks`) return Response.json({ keys: [rsa.publicJwk, mlDsa.publicJwk] });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

const idToken = (key: SigningKey) =>
  new SignJWT({ nonce: 'n-1' })
    .setProtectedHeader({ alg: key.alg, kid: key.kid })
    .setIssuer(ISSUER)
    .setAudience(CLIENT)
    .setSubject('person-1')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key.privateKey);

const verifyWith = async (
  key: SigningKey,
  advertised: string[] | undefined,
  algorithms?: readonly SigningAlgorithm[],
) => {
  const oidc = createOidc({
    fetch: issuerAnswering(advertised),
    ...(algorithms ? { algorithms } : {}),
  });
  return oidc.verifyIdToken(await oidc.discover(ISSUER), await idToken(key), CLIENT, 'n-1');
};

describe('the algorithms the BFF accepts for an ID token', () => {
  it('accepts an ML-DSA ID token by default only when the discovery document advertises it', async () => {
    await expect(verifyWith(rsa, ['RS256'])).resolves.toMatchObject({ sub: 'person-1' });
    await expect(verifyWith(mlDsa, ['RS256'])).rejects.toThrow();
    await expect(verifyWith(mlDsa, ['RS256', 'ML-DSA-65'])).resolves.toMatchObject({
      sub: 'person-1',
    });
  });

  it('refuses an RS256 ID token when only ML-DSA is configured', async () => {
    await expect(verifyWith(rsa, ['RS256', 'ML-DSA-65'], ['ML-DSA-65'])).rejects.toThrow();
  });

  it('accepts an ML-DSA ID token when it is configured and the discovery document advertises it', async () => {
    await expect(verifyWith(mlDsa, ['RS256', 'ML-DSA-65'], ['ML-DSA-65'])).resolves.toMatchObject({
      sub: 'person-1',
    });
    await expect(verifyWith(mlDsa, undefined, ['ML-DSA-65'])).resolves.toMatchObject({
      sub: 'person-1',
    });
  });

  it('refuses an algorithm the discovery document does not advertise, even when configured', async () => {
    await expect(verifyWith(mlDsa, ['RS256'], ['ML-DSA-65', 'RS256'])).rejects.toThrow();
    await expect(verifyWith(rsa, ['RS256'], ['ML-DSA-65', 'RS256'])).resolves.toMatchObject({
      sub: 'person-1',
    });
  });

  it('never accepts none or an HMAC algorithm because a discovery document advertises it', async () => {
    const oidc = createOidc({ fetch: issuerAnswering(['none', 'HS256', 'RS256']) });
    const discovery = await oidc.discover(ISSUER);
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({
        iss: ISSUER,
        aud: CLIENT,
        sub: 'x',
        nonce: 'n-1',
        exp: Math.floor(Date.now() / 1000) + 60,
      }),
    ).toString('base64url');
    await expect(
      oidc.verifyIdToken(discovery, `${header}.${body}.`, CLIENT, 'n-1'),
    ).rejects.toThrow();
    const hsHeader = Buffer.from(JSON.stringify({ alg: 'HS256', kid: rsa.kid })).toString(
      'base64url',
    );
    const secret = Buffer.from(JSON.stringify(rsa.publicJwk));
    const mac = createHmac('sha256', secret).update(`${hsHeader}.${body}`).digest('base64url');
    await expect(
      oidc.verifyIdToken(discovery, `${hsHeader}.${body}.${mac}`, CLIENT, 'n-1'),
    ).rejects.toThrow();
  });
});
