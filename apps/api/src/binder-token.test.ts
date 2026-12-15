import { createSigningKey, type SigningKey } from '@genai/identity';
import { createLocalJWKSet, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  binderTrustFrom,
  isWorkload,
  recorderTrustFrom,
  type WorkloadTrust,
} from './binder-token.js';

const principal = '0b5c1f0e-6f0a-4c41-9d1e-2a6b7c8d9e0f';
const tenant = 'a1b2c3d4-e5f6-4789-8abc-def012345678';
const recorder = {
  GENAI_DEMO_RECORDER_PRINCIPAL_ID: principal,
  GENAI_DEMO_RECORDER_TENANT_ID: tenant,
  GENAI_DEMO_RECORDER_AUDIENCE: 'api://genki-test-api',
};

describe('workload trust from the environment', () => {
  it('trusts no recorder identity unless its principal, tenant and audience are set and the ids are GUIDs', () => {
    expect(recorderTrustFrom(recorder)).toMatchObject({
      principalId: principal,
      tenantId: tenant,
      audience: 'api://genki-test-api',
    });
    for (const name of Object.keys(recorder))
      expect(recorderTrustFrom({ ...recorder, [name]: '' }), name).toBeUndefined();
    expect(
      recorderTrustFrom({ ...recorder, GENAI_DEMO_RECORDER_PRINCIPAL_ID: 'recorder' }),
    ).toBeUndefined();
    expect(
      recorderTrustFrom({ ...recorder, GENAI_DEMO_RECORDER_TENANT_ID: 'digdir' }),
    ).toBeUndefined();
  });

  it('keeps the recorder and the binder apart: neither reads the other’s settings', () => {
    expect(binderTrustFrom(recorder)).toBeUndefined();
    expect(
      recorderTrustFrom({
        GENAI_HOSTNAME_BINDER_PRINCIPAL_ID: principal,
        GENAI_HOSTNAME_BINDER_TENANT_ID: tenant,
        GENAI_HOSTNAME_BINDER_AUDIENCE: 'api://genki-test-api',
      }),
    ).toBeUndefined();
  });
});

describe('the signing algorithms of a workload token', () => {
  const workloadToken = (key: SigningKey) =>
    new SignJWT({ tid: tenant, oid: principal })
      .setProtectedHeader({ alg: key.alg, kid: key.kid })
      .setIssuer(`https://login.microsoftonline.com/${tenant}/v2.0`)
      .setAudience('api://genki-test-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key.privateKey);

  const trustFor = (keys: SigningKey[], env: Record<string, string> = {}): WorkloadTrust => ({
    ...(recorderTrustFrom({ ...recorder, ...env }) as WorkloadTrust),
    keys: createLocalJWKSet({ keys: keys.map((k) => k.publicJwk) }),
  });

  it('trusts workload tokens with the algorithms of the setting, RS256 and ML-DSA-65 or -87 by default', async () => {
    const rsa = await createSigningKey('workload-rsa');
    const mlDsa = await createSigningKey('workload-ml-dsa', 'ML-DSA-65');
    const both = [rsa, mlDsa];
    expect(recorderTrustFrom(recorder)?.algorithms).toEqual(['RS256', 'ML-DSA-65', 'ML-DSA-87']);
    expect(await isWorkload(trustFor(both), `Bearer ${await workloadToken(rsa)}`)).toBe(true);
    expect(await isWorkload(trustFor(both), `Bearer ${await workloadToken(mlDsa)}`)).toBe(true);
    const rsaOnly = trustFor(both, { GENAI_DEMO_RECORDER_SIGNING_ALGORITHMS: 'RS256' });
    expect(await isWorkload(rsaOnly, `Bearer ${await workloadToken(mlDsa)}`)).toBe(false);
    const configured = trustFor(both, { GENAI_DEMO_RECORDER_RETIRE_CLASSICAL_SIGNATURES: 'true' });
    expect(await isWorkload(configured, `Bearer ${await workloadToken(mlDsa)}`)).toBe(true);
    expect(await isWorkload(configured, `Bearer ${await workloadToken(rsa)}`)).toBe(false);
  });

  it('refuses to start when a workload lists an HMAC algorithm', () => {
    expect(() =>
      binderTrustFrom({
        GENAI_HOSTNAME_BINDER_PRINCIPAL_ID: principal,
        GENAI_HOSTNAME_BINDER_TENANT_ID: tenant,
        GENAI_HOSTNAME_BINDER_AUDIENCE: 'api://genki-test-api',
        GENAI_HOSTNAME_BINDER_SIGNING_ALGORITHMS: 'HS256',
      }),
    ).toThrow(/GENAI_HOSTNAME_BINDER_SIGNING_ALGORITHMS/);
  });
});
