import { describe, expect, it } from 'vitest';
import {
  type Expected,
  type Handshake,
  type Report,
  differences,
  expectedFrom,
  issueTitle,
  pageText,
  helloGroups,
  keyOf,
  markdown,
  probeHost,
  probeIssuer,
  readHandshake,
  run,
  syncIssue,
  watchValue,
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

  it('refuses an issuer whose jwks_uri is not https', async () => {
    const requested: string[] = [];
    const fetch = async (url: string) => {
      requested.push(url);
      return json({
        id_token_signing_alg_values_supported: ['RS256'],
        jwks_uri: 'http://issuer.example/jwks',
      });
    };
    const result = await probeIssuer('https://issuer.example', fetch);
    expect(result).toMatchObject({
      verdict: 'error',
      error: 'not https: http://issuer.example/jwks',
    });
    expect(requested).toEqual(['https://issuer.example/.well-known/openid-configuration']);
  });

  it('falls back to the OAuth server metadata when an issuer has no OpenID discovery', async () => {
    const requested: string[] = [];
    const fetch = async (url: string) => {
      requested.push(url);
      if (url.endsWith('/openid-configuration')) return new Response('not found', { status: 404 });
      if (url.endsWith('/oauth-authorization-server'))
        return json({
          token_endpoint_auth_signing_alg_values_supported: ['RS256', 'RS384'],
          jwks_uri: 'https://issuer.example/jwks',
        });
      return json({ keys: [{ kty: 'RSA', n: Buffer.alloc(384, 1).toString('base64url') }] });
    };
    const result = await probeIssuer('https://issuer.example/', fetch);
    expect(requested).toEqual([
      'https://issuer.example/.well-known/openid-configuration',
      'https://issuer.example/.well-known/oauth-authorization-server',
      'https://issuer.example/jwks',
    ]);
    expect(result).toMatchObject({
      signingAlgs: [],
      clientAssertionAlgs: ['RS256', 'RS384'],
      keys: [{ kty: 'RSA', size: '3072', verdict: 'classical' }],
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

  describe('against the expected state', () => {
    const report = (group: string): Report => ({
      checkedAt: now().toISOString(),
      runtime: { node: 'v24', openssl: '3.5', offersHybrid: true },
      hosts: [
        {
          host: 'portal.example',
          protocol: 'TLSv1.3',
          group,
          leaf: 'RSA 2048',
          verdict: 'classical',
        },
        { host: 'down.example', protocol: null, verdict: 'error', error: 'ETIMEDOUT' },
      ],
      issuers: [
        {
          issuer: 'https://issuer.example',
          signingAlgs: ['RS256'],
          keys: [
            { kty: 'RSA', alg: 'RS256', size: '2048', verdict: 'classical' },
            { kty: 'RSA', size: '2048', verdict: 'classical' },
          ],
          verdict: 'classical',
        },
      ],
      watches: [{ id: 'page', url: 'https://page.example', value: 'sha256:aa' }],
    });
    const expected: Expected = expectedFrom(report('X25519'));

    interface Call {
      method: string;
      url: string;
      body?: Record<string, unknown>;
    }
    const github = (openIssues: { number: number; title: string }[]) => {
      const calls: Call[] = [];
      const fetch = async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        calls.push({
          method,
          url,
          ...(init?.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}),
        });
        return method === 'GET' ? json(openIssues) : json({});
      };
      return { calls, fetch };
    };
    const token = ['test', 'token'].join('-');

    it('the expected state taken from a report matches it, ignoring unreachable hosts', () => {
      expect(expected.hosts).toEqual({ 'portal.example': { group: 'X25519', leaf: 'RSA 2048' } });
      expect(expected.issuers['https://issuer.example']).toEqual({
        algs: ['RS256'],
        keys: ['RSA 2048'],
      });
      expect(differences(report('X25519'), expected)).toEqual([]);
    });

    it('a better group is a difference too', () => {
      expect(differences(report('X25519MLKEM768'), expected)).toEqual([
        {
          kind: 'host',
          id: 'portal.example',
          expected: 'X25519 RSA 2048',
          actual: 'X25519MLKEM768 RSA 2048',
        },
      ]);
    });

    it('a changed host opens the issue', async () => {
      const { calls, fetch } = github([]);
      const found = differences(report('X25519MLKEM768'), expected);
      const action = await syncIssue({ found, repo: 'org/repo', token, fetch });
      expect(action).toBe('open');
      const created = calls.find(
        (c) => c.method === 'POST' && c.url.endsWith('/repos/org/repo/issues'),
      );
      expect(created?.body?.title).toBe(issueTitle);
      expect(String(created?.body?.body)).toContain(
        '| host portal.example | X25519 RSA 2048 | X25519MLKEM768 RSA 2048 |',
      );
    });

    it('a still changed host updates the open issue instead of opening another', async () => {
      const { calls, fetch } = github([{ number: 7, title: issueTitle }]);
      const found = differences(report('X25519MLKEM768'), expected);
      expect(await syncIssue({ found, repo: 'org/repo', token, fetch })).toBe('update');
      expect(calls.filter((c) => c.method !== 'GET')).toEqual([
        expect.objectContaining({
          method: 'PATCH',
          url: 'https://api.github.com/repos/org/repo/issues/7',
        }),
      ]);
    });

    it('matching expected state closes it', async () => {
      const { calls, fetch } = github([{ number: 7, title: issueTitle }]);
      const found = differences(report('X25519'), expected);
      expect(await syncIssue({ found, repo: 'org/repo', token, fetch })).toBe('close');
      expect(calls.at(-1)).toEqual({
        method: 'PATCH',
        url: 'https://api.github.com/repos/org/repo/issues/7',
        body: { state: 'closed' },
      });
    });

    it('matching expected state with no open issue touches nothing', async () => {
      const { calls, fetch } = github([]);
      expect(await syncIssue({ found: [], repo: 'org/repo', token, fetch })).toBe('none');
      expect(calls.every((c) => c.method === 'GET')).toBe(true);
    });
  });

  it('a watched page is hashed on its article text, not its nonces', () => {
    const page = (nonce: string, text: string) =>
      `<html><script nonce="${nonce}">x</script><main><nav>Menu</nav><article><h1>Kvantemigrasjon</h1><p>${text}</p></article></main><footer>f</footer></html>`;
    expect(pageText(page('a', 'Råd'))).toBe('Kvantemigrasjon Råd');
    const watch = { id: 'nsm', url: 'https://nsm.example' };
    expect(watchValue(watch, page('a', 'Råd'))).toBe(watchValue(watch, page('b', 'Råd')));
    expect(watchValue(watch, page('a', 'Råd'))).not.toBe(watchValue(watch, page('a', 'Nye råd')));
    const spec = { ...watch, contains: 'is not supported' };
    expect(watchValue(spec, 'TLS 1.3 is not supported')).toBe('still says it');
    expect(watchValue(spec, 'TLS1_3')).toBe('no longer says it');
  });
});
