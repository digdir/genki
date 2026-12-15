import { createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadKeyClassMap, type KeyClassMap, type Run } from './key-classes.ts';
import { generateClientKey, publicJwk, rotate, signJwt } from './key-rotate.ts';

const map = loadKeyClassMap();
const now = new Date('2027-01-15T10:00:00Z');
const privateFields = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'priv'];

const rsaJwk = (kid: string) => ({
  ...generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' }),
  kid,
  alg: 'RS256',
  use: 'sig',
});

const harness = (
  options: {
    secretNames?: string[];
    jwksStatus?: number;
    registeredKids?: string[];
    clientKeyText?: string;
  } = {},
) => {
  const clientKey = rsaJwk('genki-current');
  const adminKey = rsaJwk('genki-admin');
  const adminToken = randomBytes(18).toString('base64url');
  const calls: { args: readonly string[]; input?: string }[] = [];
  const requests: { url: string; init?: RequestInit }[] = [];
  const run: Run = (_command, args, input) => {
    calls.push({ args, input });
    const name = args[args.indexOf('--name') + 1];
    if (args[2] === 'show')
      return name === 'maskinporten-admin-key'
        ? JSON.stringify(adminKey)
        : (options.clientKeyText ?? JSON.stringify(clientKey));
    if (args[1] === 'revision' && args[2] === 'list') return 'rev-a\nrev-b\n';
    if (args[2] === 'list') return JSON.stringify(options.secretNames ?? []);
    return '';
  };
  const fetchFake = (async (url: string | URL, init?: RequestInit) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith('/token'))
      return new Response(JSON.stringify({ access_token: adminToken }), { status: 200 });
    if (!init?.method)
      return new Response(
        JSON.stringify((options.registeredKids ?? ['genki-current']).map((kid) => ({ kid }))),
        { status: 200 },
      );
    return new Response('{}', { status: options.jwksStatus ?? 201 });
  }) as typeof fetch;
  const lines: string[] = [];
  return {
    calls,
    requests,
    lines,
    clientKey,
    adminKey,
    adminToken,
    deps: {
      run,
      fetch: fetchFake,
      env: {
        MASKINPORTEN_ISSUER: 'https://test.maskinporten.no/',
        ALTINN_PDP_MASKINPORTEN_CLIENT_ID: 'client-1',
        MASKINPORTEN_ADMIN_CLIENT_ID: 'admin-1',
      },
      now,
      write: (line: string) => lines.push(line),
    },
  };
};

const sets = (calls: { args: readonly string[]; input?: string }[]) =>
  calls.filter((c) => c.args[0] === 'keyvault' && c.args[2] === 'set');

describe('key rotation', () => {
  it('changes nothing without --apply', async () => {
    const h = harness();
    expect(await rotate(['docling-api-key'], map, h.deps)).toBe(0);
    expect(await rotate(['altinn-pdp-maskinporten-key'], map, h.deps)).toBe(0);
    expect(sets(h.calls)).toEqual([]);
    expect(h.calls.filter((c) => c.args[2] === 'restart')).toEqual([]);
    expect(h.requests.filter((r) => r.init?.method === 'POST' && r.url.endsWith('/jwks'))).toEqual(
      [],
    );
    expect(h.lines.join('\n')).toContain('Would add a new version of docling-api-key');
  });

  it('an HMAC key gets a new version expiring at its class age, then its readers restart', async () => {
    const h = harness();
    await rotate(['docling-api-key', '--apply'], map, h.deps);
    const [set] = sets(h.calls);
    expect(set?.args).toEqual(
      expect.arrayContaining(['--name', 'docling-api-key', '--file', '/dev/stdin']),
    );
    expect(set?.args[set.args.indexOf('--expires') + 1]).toBe('2028-01-15T10:00:00Z');
    expect(Buffer.from(set?.input ?? '', 'base64')).toHaveLength(32);
    const restarted = h.calls
      .filter((c) => c.args[2] === 'restart')
      .map(
        (c) =>
          `${c.args[c.args.indexOf('--name') + 1]}/${c.args[c.args.indexOf('--revision') + 1]}`,
      );
    expect(restarted).toEqual([
      'genai-test-worker/rev-a',
      'genai-test-worker/rev-b',
      'genai-test-docling/rev-a',
      'genai-test-docling/rev-b',
    ]);
  });

  it('the content master key rotates to the next numbered secret and points at the re-wrap', async () => {
    const h = harness({
      secretNames: ['content-master-key', 'content-master-key-2', 'docling-api-key'],
    });
    await rotate(['content-master-key-2', '--apply'], map, h.deps);
    const [set] = sets(h.calls);
    expect(set?.args[set.args.indexOf('--name') + 1]).toBe('content-master-key-3');
    expect(Buffer.from(set?.input ?? '', 'base64')).toHaveLength(32);
    const plan = h.lines.join('\n');
    expect(plan).toContain('node scripts/content-rewrap.ts --dry-run');
    expect(plan).toContain('no older revision is still active');
    expect(plan).toContain('--platform-login-subject-key');
    expect(plan).toContain('platform-login-subject-key and add that name to keyVaultSecretNames');
    expect(plan).toContain('pending: 0');
    expect(plan.indexOf('pending: 0. Only then remove the old key')).toBeGreaterThan(0);
  });

  it('refuses a key genki cannot rotate by itself, with the reason', async () => {
    const h = harness();
    expect(await rotate(['access-person-key-secret', '--apply'], map, h.deps)).toBe(1);
    expect(h.calls).toEqual([]);
    expect(h.lines.join('\n')).toContain('stored service limit');
  });

  it('a Maskinporten key is registered next to the current one before Key Vault gets it', async () => {
    const h = harness();
    await rotate(['altinn-pdp-maskinporten-key', '--apply'], map, h.deps);
    const token = h.requests[0];
    expect(token?.url).toBe('https://test.maskinporten.no/token');
    const assertion = new URLSearchParams(String(token?.init?.body)).get('assertion') ?? '';
    const [header, payload, signature] = assertion.split('.');
    expect(JSON.parse(Buffer.from(payload ?? '', 'base64url').toString())).toMatchObject({
      iss: 'admin-1',
      aud: 'https://test.maskinporten.no/',
      scope: 'idporten:dcr.write',
    });
    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${payload}`),
        createPublicKey({ key: h.adminKey, format: 'jwk' }),
        Buffer.from(signature ?? '', 'base64url'),
      ),
    ).toBe(true);
    const jwks = h.requests[2];
    expect(jwks?.url).toBe('https://api.test.samarbeid.digdir.no/clients/client-1/jwks');
    expect(jwks?.init?.method).toBe('POST');
    const keys = (JSON.parse(String(jwks?.init?.body)) as { keys: Record<string, unknown>[] }).keys;
    expect(keys.map((k) => k.kid)).toEqual(['genki-current', expect.stringMatching(/^genki-/)]);
    for (const key of keys) {
      expect(key).toMatchObject({ kty: 'RSA', alg: 'RS256', use: 'sig' });
      for (const field of privateFields) expect(key).not.toHaveProperty(field);
    }
    expect(Buffer.from(String(keys[1]?.n), 'base64url')).toHaveLength(384);
    const [set] = sets(h.calls);
    const stored = JSON.parse(set?.input ?? '{}') as Record<string, unknown>;
    expect(stored.kid).toBe(keys[1]?.kid);
    expect(stored).toHaveProperty('d');
    expect(set?.args[set.args.indexOf('--expires') + 1]).toBe('2028-01-15T10:00:00Z');
  });

  it('leaves Key Vault unchanged when the self-service API refuses the new key', async () => {
    const h = harness({ jwksStatus: 403 });
    await expect(rotate(['altinn-pdp-maskinporten-key', '--apply'], map, h.deps)).rejects.toThrow(
      'Key Vault is unchanged',
    );
    expect(sets(h.calls)).toEqual([]);
  });

  it('refuses a Maskinporten key algorithm the config does not list as accepted', async () => {
    const h = harness();
    const pqc: KeyClassMap = {
      ...map,
      maskinporten: { ...map.maskinporten, algorithm: 'ML-DSA-87' },
    };
    await expect(rotate(['altinn-pdp-maskinporten-key', '--apply'], pqc, h.deps)).rejects.toThrow(
      'does not accept ML-DSA-87',
    );
    expect(h.requests).toEqual([]);
  });

  it('makes ML-DSA-87 client keys once Maskinporten accepts them', () => {
    const key = generateClientKey('ML-DSA-87');
    expect(key).toMatchObject({ alg: 'ML-DSA-87', use: 'sig' });
    const pub = publicJwk(key) as Record<string, unknown>;
    expect(pub.alg).toBe('ML-DSA-87');
    for (const field of privateFields) expect(pub).not.toHaveProperty(field);
    const [header, payload, signature] = signJwt(key, { iss: 'x' }).split('.');
    expect(
      verify(
        null,
        Buffer.from(`${header}.${payload}`),
        createPublicKey({ key: pub, format: 'jwk' }),
        Buffer.from(signature ?? '', 'base64url'),
      ),
    ).toBe(true);
  });

  it('no secret value ever appears in output', async () => {
    const h = harness({ secretNames: ['content-master-key'] });
    await rotate(['docling-api-key', '--apply'], map, h.deps);
    await rotate(['content-master-key', '--apply'], map, h.deps);
    await rotate(['altinn-pdp-maskinporten-key', '--apply'], map, h.deps);
    const values = sets(h.calls).map((c) => c.input ?? '');
    const stored = JSON.parse(values[2] ?? '{}') as Record<string, string>;
    const privates = [h.clientKey.d, h.adminKey.d, h.adminToken, stored.d, stored.p, stored.q];
    expect(privates.every(Boolean)).toBe(true);
    const output = [...h.lines, ...h.calls.flatMap((c) => c.args)].join('\n');
    for (const secret of [...values, ...privates]) expect(output).not.toContain(secret);
  });

  it('lists the registered Maskinporten keys first and removes only those not in use, before the POST', async () => {
    const h = harness({ registeredKids: ['genki-old', 'genki-current'] });
    expect(await rotate(['altinn-pdp-maskinporten-key'], map, h.deps)).toBe(0);
    const plan = h.lines.join('\n');
    expect(plan).toContain('Keeping genki-current');
    expect(plan).toContain('removing genki-old');
    expect(h.requests.map((r) => r.init?.method ?? 'GET')).toEqual(['POST', 'GET']);
    expect(h.requests[1]?.url).toBe('https://api.test.samarbeid.digdir.no/clients/client-1/jwks');

    const applied = harness({ registeredKids: ['genki-old', 'genki-current'] });
    await rotate(['altinn-pdp-maskinporten-key', '--apply'], map, applied.deps);
    const removalLine = applied.lines.findIndex((l) => l.includes('removing genki-old'));
    const registeredLine = applied.lines.findIndex((l) => l.startsWith('registered key'));
    expect(removalLine).toBeGreaterThanOrEqual(0);
    expect(removalLine).toBeLessThan(registeredLine);
    const posted = applied.requests.find(
      (r) => r.init?.method === 'POST' && r.url.endsWith('/jwks'),
    );
    const kids = (JSON.parse(String(posted?.init?.body)) as { keys: { kid: string }[] }).keys.map(
      (k) => k.kid,
    );
    expect(kids[0]).toBe('genki-current');
    expect(kids).not.toContain('genki-old');
    expect(kids).toHaveLength(2);
  });

  it('a stored key that is not a JSON JWK fails without showing its text', async () => {
    const leaked = randomBytes(24).toString('base64');
    const h = harness({ clientKeyText: `{"kty":"RSA","d":"${leaked}"` });
    const error = await rotate(['altinn-pdp-maskinporten-key', '--apply'], map, h.deps).catch(
      (e: unknown) => e as Error,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('altinn-pdp-maskinporten-key is not a JSON JWK');
    expect((error as Error).cause).toBeUndefined();
    expect([(error as Error).message, ...h.lines].join('\n')).not.toContain(leaked);
    expect(h.requests).toEqual([]);
  });
});
