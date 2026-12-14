import { createHmac, randomBytes } from 'node:crypto';
import { createLocalJWKSet, exportJWK, generateKeyPair, importJWK, SignJWT, type JWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  acceptedAlgorithms,
  createMockAnsattporten,
  createMockMaskinporten,
  createSigningKey,
  createTokenVerifier,
  isPrivateSigningJwk,
  issuerSigningAlgorithms,
  maskinportenTokens,
  signingAlgorithmsFrom,
  type IdentityTestDataInput,
  type SigningAlgorithm,
  type SigningKey,
  type TrustedIssuer,
} from './index.js';

const ISSUER = 'http://ansattporten.test';
const MP_ISSUER = 'http://maskinporten.test';
const API = 'https://genai.test/api';
const KA = 'urn:altinn:resource:digdir-kunnskapsassistent';
const DIGDIR = '991825827';
const NAV = '889640782';

let rsa: SigningKey;
let mlDsa65: SigningKey;
let mlDsa87: SigningKey;
let systemKey: JWK;
let data: IdentityTestDataInput;

beforeAll(async () => {
  rsa = await createSigningKey('rsa-1');
  mlDsa65 = await createSigningKey('ml-dsa-65-1', 'ML-DSA-65');
  mlDsa87 = await createSigningKey('ml-dsa-87-1', 'ML-DSA-87');
  const system = await generateKeyPair('ML-DSA-65', { extractable: true });
  systemKey = { ...(await exportJWK(system.privateKey)), alg: 'ML-DSA-65', kid: 'nav-pq' };
  data = {
    persons: [
      {
        pid: '45840375084',
        name: 'Kari Nordmann',
        parties: [
          { orgno: DIGDIR, name: 'DIGITALISERINGSDIREKTORATET', resources: { [KA]: ['read'] } },
        ],
      },
    ],
    clients: [
      { clientId: 'genai-portal', redirectUris: ['https://portal.test/callback'], audience: API },
    ],
    systems: [
      {
        clientId: 'nav-pq',
        consumer: NAV,
        scopes: ['digdir:genai.invoke'],
        publicKey: { ...(await exportJWK(system.publicKey)), alg: 'ML-DSA-65', kid: 'nav-pq' },
      },
    ],
  };
});

const ansattporten = (
  keys: readonly SigningKey[],
  algorithms?: readonly SigningAlgorithm[],
): TrustedIssuer => ({
  kind: 'ansattporten',
  issuer: ISSUER,
  audience: API,
  keys: createLocalJWKSet({ keys: keys.map((k) => k.publicJwk) }),
  trustedClients: ['genai-portal'],
  ...(algorithms ? { algorithms } : {}),
});

const accessTokenFrom = async (key: SigningKey) =>
  (
    await createMockAnsattporten({ issuer: ISSUER, key, testData: data }).testTokens(
      '45840375084',
      'genai-portal',
      [KA],
    )
  ).access_token;

const verify = (issuer: TrustedIssuer, token: string) =>
  createTokenVerifier({ issuers: [issuer] }).verify(token);

const headerOf = (token: string) =>
  JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString()) as { alg: string };

const unsigned = (alg: string, signature = '') =>
  [
    Buffer.from(JSON.stringify({ alg, typ: 'JWT' })).toString('base64url'),
    Buffer.from(
      JSON.stringify({
        iss: ISSUER,
        aud: API,
        sub: 'x',
        acr: 'idporten-loa-substantial',
        client_id: 'genai-portal',
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 60,
      }),
    ).toString('base64url'),
    signature,
  ].join('.');

describe('the signing algorithms an issuer is configured for', () => {
  it('defaults to RS256, ML-DSA-65 and ML-DSA-87 when the setting is unset or empty', () => {
    expect(signingAlgorithmsFrom(undefined, 'X')).toEqual(['RS256', 'ML-DSA-65', 'ML-DSA-87']);
    expect(signingAlgorithmsFrom('  ', 'X')).toEqual(['RS256', 'ML-DSA-65', 'ML-DSA-87']);
  });

  it('an issuer with classical signatures retired keeps only its ML-DSA algorithms', () => {
    expect(issuerSigningAlgorithms({ X_RETIRE_CLASSICAL_SIGNATURES: 'true' }, 'X')).toEqual([
      'ML-DSA-65',
      'ML-DSA-87',
    ]);
    expect(issuerSigningAlgorithms({ X_RETIRE_CLASSICAL_SIGNATURES: 'false' }, 'X')).toEqual([
      'RS256',
      'ML-DSA-65',
      'ML-DSA-87',
    ]);
  });

  it('refuses to start when classical signatures are retired and no ML-DSA algorithm is left, or the switch is not true or false', () => {
    expect(() =>
      issuerSigningAlgorithms(
        { X_SIGNING_ALGORITHMS: 'RS256', X_RETIRE_CLASSICAL_SIGNATURES: 'true' },
        'X',
      ),
    ).toThrow(/X_RETIRE_CLASSICAL_SIGNATURES/);
    expect(() => issuerSigningAlgorithms({ X_RETIRE_CLASSICAL_SIGNATURES: 'yes' }, 'X')).toThrow(
      /true or false/,
    );
  });

  it('reads a comma or space separated list of asymmetric algorithms', () => {
    expect(signingAlgorithmsFrom('ML-DSA-65, RS256 ML-DSA-87', 'X')).toEqual([
      'ML-DSA-65',
      'RS256',
      'ML-DSA-87',
    ]);
  });

  it('refuses none, an HMAC algorithm and any name it does not know, naming the setting', () => {
    for (const value of ['none', 'HS256', 'RS256,HS512', 'ML-DSA-65-ES256'])
      expect(() => signingAlgorithmsFrom(value, 'ANSATTPORTEN_SIGNING_ALGORITHMS')).toThrow(
        /ANSATTPORTEN_SIGNING_ALGORITHMS/,
      );
  });

  it('accepts only the allowlist and the discovery document both name', () => {
    expect(acceptedAlgorithms(['ML-DSA-65', 'RS256'], ['RS256', 'none', 'HS256'])).toEqual([
      'RS256',
    ]);
    expect(acceptedAlgorithms(['ML-DSA-65'], ['RS256'])).toEqual([]);
    expect(acceptedAlgorithms(undefined, undefined)).toEqual(['RS256', 'ML-DSA-65', 'ML-DSA-87']);
  });
});

describe('verifying ML-DSA signed tokens by configuration', () => {
  it('an issuer configured for ML-DSA-65 verifies an ML-DSA-65 token from the mock', async () => {
    const token = await accessTokenFrom(mlDsa65);
    expect(headerOf(token).alg).toBe('ML-DSA-65');
    const { principal } = await verify(ansattporten([mlDsa65], ['ML-DSA-65']), token);
    expect(principal).toMatchObject({ kind: 'employee', issuer: ISSUER });
  });

  it('an issuer configured for ML-DSA-87 verifies an ML-DSA-87 token from the mock', async () => {
    const token = await accessTokenFrom(mlDsa87);
    expect(headerOf(token).alg).toBe('ML-DSA-87');
    const { principal } = await verify(ansattporten([mlDsa87], ['ML-DSA-87']), token);
    expect(principal).toMatchObject({ kind: 'employee', issuer: ISSUER });
  });

  it('an issuer left at the default accepts ML-DSA-65 and -87 only with a key its JWKS publishes', async () => {
    const token = await accessTokenFrom(mlDsa65);
    await expect(verify(ansattporten([rsa, mlDsa65]), token)).resolves.toMatchObject({
      principal: { kind: 'employee' },
    });
    await expect(verify(ansattporten([rsa]), token)).rejects.toMatchObject({
      code: 'invalid_token',
    });
    await expect(
      verify(ansattporten([rsa, mlDsa87]), await accessTokenFrom(mlDsa87)),
    ).resolves.toMatchObject({ principal: { kind: 'employee' } });
  });

  it('an issuer left at the default rejects ML-DSA-44', async () => {
    const mlDsa44 = await createSigningKey('ml-dsa-44-1', 'ML-DSA-44');
    await expect(
      verify(ansattporten([rsa, mlDsa44]), await accessTokenFrom(mlDsa44)),
    ).rejects.toMatchObject({ code: 'invalid_token' });
  });

  it('an issuer with classical signatures retired rejects an RS256 token', async () => {
    const algorithms = issuerSigningAlgorithms({ X_RETIRE_CLASSICAL_SIGNATURES: 'true' }, 'X');
    await expect(
      verify(ansattporten([rsa, mlDsa65], algorithms), await accessTokenFrom(rsa)),
    ).rejects.toMatchObject({ code: 'invalid_token' });
    await expect(
      verify(ansattporten([rsa, mlDsa65], algorithms), await accessTokenFrom(mlDsa65)),
    ).resolves.toMatchObject({ principal: { kind: 'employee' } });
  });

  it('an issuer configured for ML-DSA rejects an RS256 token unless RS256 is also allowed', async () => {
    const token = await accessTokenFrom(rsa);
    await expect(verify(ansattporten([rsa, mlDsa65], ['ML-DSA-65']), token)).rejects.toMatchObject({
      code: 'invalid_token',
    });
    await expect(
      verify(ansattporten([rsa, mlDsa65], ['ML-DSA-65', 'RS256']), token),
    ).resolves.toMatchObject({ principal: { kind: 'employee' } });
  });

  it('rejects a token whose header alg is outside the allowlist even when the key would verify it', async () => {
    const loose = { ...rsa.publicJwk };
    delete loose.alg;
    const issuer: TrustedIssuer = {
      ...ansattporten([rsa], ['RS256']),
      keys: createLocalJWKSet({ keys: [loose] }),
    };
    const ps256 = await new SignJWT({ acr: 'idporten-loa-substantial', client_id: 'genai-portal' })
      .setProtectedHeader({ alg: 'PS256', kid: rsa.kid })
      .setIssuer(ISSUER)
      .setAudience(API)
      .setSubject('x')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(await importJWK({ ...(await exportJWK(rsa.privateKey)), alg: 'PS256' }, 'PS256'));
    await expect(verify(issuer, ps256)).rejects.toMatchObject({ code: 'invalid_token' });

    const levels = await accessTokenFrom(mlDsa65);
    await expect(
      verify(ansattporten([mlDsa65, mlDsa87], ['ML-DSA-87']), levels),
    ).rejects.toMatchObject({ code: 'invalid_token' });
  });

  it('always rejects none and HS256 for an issuer with a JWKS, even when they are listed', async () => {
    const listed = ['RS256', 'none', 'HS256'] as unknown as SigningAlgorithm[];
    const issuer = ansattporten([rsa], listed);
    const secret = Buffer.from(JSON.stringify(rsa.publicJwk));
    const hsInput = unsigned('HS256').slice(0, -1);
    const hs256 = `${hsInput}.${createHmac('sha256', secret).update(hsInput).digest('base64url')}`;
    for (const token of [unsigned('none'), hs256])
      await expect(verify(issuer, token)).rejects.toMatchObject({ code: 'invalid_token' });
  });

  it('rejects every token when the allowlist is empty', async () => {
    const token = await accessTokenFrom(rsa);
    await expect(verify(ansattporten([rsa], []), token)).rejects.toMatchObject({
      code: 'invalid_token',
    });
  });

  it('the mock Ansattporten advertises the algorithm it signs with in its discovery document', async () => {
    const mock = createMockAnsattporten({ issuer: ISSUER, key: mlDsa65, testData: data });
    const discovery = (await (
      await mock.app.request('/.well-known/openid-configuration')
    ).json()) as { id_token_signing_alg_values_supported: string[] };
    const jwks = (await (await mock.app.request('/jwks.json')).json()) as { keys: JWK[] };
    expect(discovery.id_token_signing_alg_values_supported).toEqual(['ML-DSA-65']);
    expect(jwks.keys[0]).toMatchObject({ kty: 'AKP', alg: 'ML-DSA-65', kid: 'ml-dsa-65-1' });
  });
});

describe('Maskinporten with ML-DSA keys', () => {
  it('signs the client assertion with the ML-DSA key it is given and gets an ML-DSA-87 token the configured issuer accepts', async () => {
    const mock = createMockMaskinporten({
      issuer: MP_ISSUER,
      key: mlDsa87,
      testData: data,
      audience: API,
    });
    const sent: string[] = [];
    const tokens = maskinportenTokens({
      issuer: MP_ISSUER,
      tokenEndpoint: `${MP_ISSUER}/token`,
      clientId: 'nav-pq',
      scope: 'digdir:genai.invoke',
      privateKey: systemKey,
      fetch: async (_url, init) => {
        sent.push(String(new URLSearchParams(String(init?.body)).get('assertion')));
        return mock.app.request('/token', init);
      },
    });
    const token = await tokens.token();
    expect(headerOf(sent[0] ?? '').alg).toBe('ML-DSA-65');
    expect(headerOf(token).alg).toBe('ML-DSA-87');
    const issuer: TrustedIssuer = {
      kind: 'maskinporten',
      issuer: MP_ISSUER,
      audience: API,
      keys: createLocalJWKSet({ keys: [mlDsa87.publicJwk] }),
      algorithms: ['ML-DSA-87'],
    };
    expect((await verify(issuer, token)).principal).toMatchObject({
      kind: 'agency-system',
      tenant: NAV,
    });
    await expect(verify({ ...issuer, algorithms: ['RS256'] }, token)).rejects.toMatchObject({
      code: 'invalid_token',
    });
  });

  it('refuses a client key whose algorithm is not an asymmetric JWS algorithm', async () => {
    const tokens = maskinportenTokens({
      issuer: MP_ISSUER,
      clientId: 'nav-pq',
      scope: 'digdir:genai.invoke',
      privateKey: { kty: 'oct', k: randomBytes(32).toString('base64url'), alg: 'HS256' },
      fetch: async () => new Response('{}'),
    });
    await expect(tokens.token()).rejects.toThrow(/not an asymmetric JWS algorithm/);
  });

  it('takes an ML-DSA private key in JWK form as a signing key, but not its public half', () => {
    const publicHalf: JWK = { ...systemKey };
    delete publicHalf.priv;
    expect(isPrivateSigningJwk(systemKey as Record<string, unknown>)).toBe(true);
    expect(isPrivateSigningJwk(publicHalf as Record<string, unknown>)).toBe(false);
    expect(isPrivateSigningJwk({ ...systemKey, alg: 'RS256' } as Record<string, unknown>)).toBe(
      false,
    );
  });
});
