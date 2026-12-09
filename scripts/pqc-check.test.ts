import { describe, expect, it } from 'vitest';
import {
  type Handshake,
  type Report,
  compare,
  helloGroups,
  keyOf,
  markdown,
  probeHost,
  probeIssuer,
  readHandshake,
  run,
} from './pqc-check.ts';

const u16 = (n: number) => [n >> 8, n & 0xff];

const clientHello = (groups: number[]) => {
  const supportedGroups = [
    ...u16(0x000a),
    ...u16(2 + groups.length * 2),
    ...u16(groups.length * 2),
    ...groups.flatMap(u16),
  ];
  const versions = [...u16(0x002b), ...u16(3), 2, 0x03, 0x04];
  const extensions = [...versions, ...supportedGroups];
  const body = [
    0x03,
    0x03,
    ...new Array<number>(32).fill(7),
    0,
    ...u16(2),
    0x13,
    0x01,
    1,
    0,
    ...u16(extensions.length),
    ...extensions,
  ];
  const handshake = [0x01, 0, ...u16(body.length), ...body];
  return Buffer.from([0x16, 0x03, 0x01, ...u16(handshake.length), ...handshake]);
};

const socket = (
  group: string,
  key: { asymmetricKeyType: string; asymmetricKeyDetails: object },
) => ({
  getProtocol: () => 'TLSv1.3',
  getEphemeralKeyInfo: () => ({ type: 'TLSGroup', name: group }),
  getPeerX509Certificate: () => ({ publicKey: key }) as never,
});

const rsa2048 = { asymmetricKeyType: 'rsa', asymmetricKeyDetails: { modulusLength: 2048 } };

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const issuerFetch = (keys: object[], algs: string[]) => async (url: string) =>
  url.endsWith('/.well-known/openid-configuration')
    ? json({ id_token_signing_alg_values_supported: algs, jwks_uri: 'https://issuer.example/jwks' })
    : json({ keys });

const now = () => new Date('2026-12-09T06:00:00Z');

describe('the post-quantum check', () => {
  it('a hybrid ML-KEM group counts as quantum safe', async () => {
    const handshake = async () => readHandshake(socket('X25519MLKEM768', rsa2048));
    const result = await probeHost('altinn.example', handshake);
    expect(result).toMatchObject({
      group: 'X25519MLKEM768',
      leaf: 'RSA 2048',
      verdict: 'quantum-safe',
      leafVerdict: 'classical',
    });
  });

  it('X25519 alone counts as classical', async () => {
    const ec = { asymmetricKeyType: 'ec', asymmetricKeyDetails: { namedCurve: 'prime256v1' } };
    const result = await probeHost('portal.example', async () =>
      readHandshake(socket('X25519', ec)),
    );
    expect(result).toMatchObject({ group: 'X25519', leaf: 'EC prime256v1', verdict: 'classical' });
  });

  it('an ML-DSA JWKS key counts as quantum safe', async () => {
    expect(keyOf({ kty: 'AKP', alg: 'ML-DSA-65', kid: 'pq' })).toEqual({
      kid: 'pq',
      kty: 'AKP',
      alg: 'ML-DSA-65',
      size: 'ML-DSA-65',
      verdict: 'quantum-safe',
    });
    const result = await probeIssuer(
      'https://issuer.example',
      issuerFetch([{ kty: 'AKP', alg: 'ML-DSA-65' }], ['ML-DSA-65']),
    );
    expect(result.verdict).toBe('quantum-safe');
  });

  it('an RSA JWKS key counts as classical with its modulus size', async () => {
    const n = Buffer.alloc(256, 1).toString('base64url');
    const result = await probeIssuer(
      'https://issuer.example/',
      issuerFetch([{ kty: 'RSA', alg: 'RS256', n, e: 'AQAB' }], ['RS256']),
    );
    expect(result).toMatchObject({
      signingAlgs: ['RS256'],
      keys: [{ kty: 'RSA', alg: 'RS256', size: '2048', verdict: 'classical' }],
      verdict: 'classical',
    });
  });

  it('a lost hybrid offer in our own client fails the run', async () => {
    const deps = (groups: number[]) => ({
      clientHello: async () => clientHello(groups),
      handshake: async (): Promise<Handshake> => ({ protocol: 'TLSv1.3', group: 'X25519' }),
      fetch: issuerFetch([], ['RS256']),
      now,
    });
    const config = { hosts: ['a.example'], issuers: ['https://issuer.example'] };
    const lost = await run(config, deps([0x001d, 0x0017]));
    expect(lost.exitCode).toBe(1);
    expect(lost.report.runtime.offersHybrid).toBe(false);
    expect(markdown(lost.report)).toContain('offers X25519MLKEM768: **no**');
    const kept = await run(config, deps([0x11ec, 0x001d]));
    expect(kept.exitCode).toBe(0);
  });

  it('a classical or unreachable host does not fail the run', async () => {
    const result = await run(
      { hosts: ['down.example'], issuers: [] },
      {
        clientHello: async () => clientHello([0x11ec]),
        handshake: async () => {
          throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
        },
        fetch: issuerFetch([], []),
        now,
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.report.hosts[0]).toMatchObject({ verdict: 'error', error: 'ECONNREFUSED' });
  });

  it('reads the supported groups from a ClientHello', () => {
    expect(helloGroups(clientHello([0x11ec, 0x001d, 0x0017]))).toEqual([0x11ec, 0x001d, 0x0017]);
    expect(() => helloGroups(Buffer.from([0x17, 0, 0, 0, 0, 0]))).toThrow();
  });

  it('marks what changed since the previous run', () => {
    const report = (group: string, hosts = ['a.example']): Report => ({
      checkedAt: now().toISOString(),
      runtime: { node: 'v24', openssl: '3.5', offersHybrid: true },
      hosts: hosts.map((host) => ({
        host,
        protocol: 'TLSv1.3',
        group,
        leaf: 'RSA 2048',
        verdict: 'classical',
      })),
      issuers: [],
    });
    const compared = compare(
      report('X25519MLKEM768', ['a.example', 'b.example']),
      report('X25519'),
    );
    expect(compared.hosts.map((h) => h.change)).toEqual(['was X25519 RSA 2048', 'new']);
    expect(compare(report('X25519'), report('X25519')).hosts[0]?.change).toBe('unchanged');
    expect(markdown(report('X25519'))).toContain(
      '| a.example | X25519 | RSA 2048 | classical | first run |',
    );
  });
});
