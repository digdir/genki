import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  classify,
  expiryFor,
  loadKeyClassMap,
  runCommand,
  type ClassifiedSecret,
  type KeyClassMap,
  type Run,
} from './key-classes.ts';

export interface RotateDeps {
  run: Run;
  fetch: typeof fetch;
  env: NodeJS.ProcessEnv;
  now: Date;
  write: (line: string) => void;
}

const rsaSizes: Record<string, number> = { 'RSA-2048': 2048, 'RSA-3072': 3072, 'RSA-4096': 4096 };

export const jwkAlgorithm = (algorithm: string) => {
  if (rsaSizes[algorithm]) return 'RS256';
  if (algorithm === 'ML-DSA-87') return 'ML-DSA-87';
  throw new Error(
    `unknown key algorithm ${algorithm}: use RSA-2048, RSA-3072, RSA-4096 or ML-DSA-87`,
  );
};

const privateFields = new Set(['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'priv', 'k']);

export const publicJwk = (jwk: JsonWebKey): JsonWebKey => {
  const exported = createPublicKey({ key: jwk, format: 'jwk' }).export({ format: 'jwk' });
  const kept = Object.fromEntries(
    Object.entries(exported).filter(([field]) => !privateFields.has(field)),
  );
  return { ...kept, kid: jwk.kid, alg: jwk.alg, use: 'sig' };
};

export const generateClientKey = (algorithm: string): JsonWebKey => {
  const alg = jwkAlgorithm(algorithm);
  const modulusLength = rsaSizes[algorithm];
  const pair = modulusLength
    ? generateKeyPairSync('rsa', { modulusLength })
    : (generateKeyPairSync as unknown as (type: string) => { privateKey: KeyObject })('ml-dsa-87');
  return {
    ...pair.privateKey.export({ format: 'jwk' }),
    kid: `genki-${randomUUID()}`,
    alg,
    use: 'sig',
  };
};

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

export const signJwt = (jwk: JsonWebKey, payload: Record<string, unknown>) => {
  const header = base64url(JSON.stringify({ alg: jwk.alg ?? 'RS256', kid: jwk.kid }));
  const body = base64url(JSON.stringify(payload));
  const key = createPrivateKey({ key: jwk, format: 'jwk' });
  const signature = sign(
    key.asymmetricKeyType === 'rsa' ? 'sha256' : null,
    Buffer.from(`${header}.${body}`),
    key,
  );
  return `${header}.${body}.${base64url(signature)}`;
};

const setSecret = (
  run: Run,
  vault: string,
  name: string,
  value: string,
  expires: string,
  contentType?: string,
) =>
  run(
    'az',
    [
      'keyvault',
      'secret',
      'set',
      '--vault-name',
      vault,
      '--name',
      name,
      '--file',
      '/dev/stdin',
      '--expires',
      expires,
      ...(contentType ? ['--content-type', contentType] : []),
      '-o',
      'none',
    ],
    value,
  );

const readSecret = (run: Run, vault: string, name: string) =>
  run('az', [
    'keyvault',
    'secret',
    'show',
    '--vault-name',
    vault,
    '--name',
    name,
    '--query',
    'value',
    '-o',
    'tsv',
  ]).trim();

const restartReaders = (
  run: Run,
  map: KeyClassMap,
  readers: readonly string[],
  write: (line: string) => void,
) => {
  for (const app of readers) {
    const revisions = run('az', [
      'containerapp',
      'revision',
      'list',
      '--name',
      app,
      '--resource-group',
      map.resourceGroup,
      '--query',
      '[?properties.active].name',
      '-o',
      'tsv',
    ])
      .split('\n')
      .map((r) => r.trim())
      .filter(Boolean);
    for (const revision of revisions) {
      run('az', [
        'containerapp',
        'revision',
        'restart',
        '--name',
        app,
        '--resource-group',
        map.resourceGroup,
        '--revision',
        revision,
        '-o',
        'none',
      ]);
      write(`restarted ${revision}`);
    }
  }
};

const nextMasterKeyName = (run: Run, map: KeyClassMap) => {
  const names = JSON.parse(
    run('az', [
      'keyvault',
      'secret',
      'list',
      '--vault-name',
      map.vault,
      '--query',
      '[].name',
      '-o',
      'json',
    ]) || '[]',
  ) as string[];
  const versions = names
    .map((n) => /^content-master-key(?:-([0-9]+))?$/.exec(n))
    .filter((m) => m !== null)
    .map((m) => (m[1] ? Number(m[1]) : 1));
  return `content-master-key-${Math.max(1, ...versions) + 1}`;
};

const rotateNewVersion = (
  secret: ClassifiedSecret,
  map: KeyClassMap,
  deps: RotateDeps,
  apply: boolean,
) => {
  const expires = expiryFor(deps.now, secret.maxAgeDays);
  const readers = secret.readers ?? [];
  deps.write(
    `${apply ? 'Adding' : 'Would add'} a new version of ${secret.name} (32 random bytes, base64) expiring ${expires}, then restart the active revisions of ${readers.join(', ') || 'no app'}.`,
  );
  if (!apply) return;
  setSecret(deps.run, map.vault, secret.name, randomBytes(32).toString('base64'), expires);
  deps.write(`added a new version of ${secret.name}`);
  restartReaders(deps.run, map, readers, deps.write);
};

const rotateMasterKey = (
  secret: ClassifiedSecret,
  map: KeyClassMap,
  deps: RotateDeps,
  apply: boolean,
) => {
  const name = nextMasterKeyName(deps.run, map);
  const version = name.slice('content-master-key-'.length);
  const expires = expiryFor(deps.now, secret.maxAgeDays);
  deps.write(
    `${apply ? 'Creating' : 'Would create'} ${name} (32 random bytes, base64) expiring ${expires}.`,
  );
  if (apply) {
    setSecret(deps.run, map.vault, name, randomBytes(32).toString('base64'), expires);
    deps.write(`created ${name}`);
  }
  deps.write(
    [
      'Then, per ADR 0070 (docs/adr/0070-versioned-content-master-keys.md#rotation-procedure):',
      `1. Add ${name} to keyVaultSecretNames and CONTENT_MASTER_KEY_ACTIVE=<current version> to appEnv in infra/env/test.bicepparam; deploy.`,
      `2. Remove CONTENT_MASTER_KEY_ACTIVE; deploy. Version ${version} now wraps new content keys.`,
      '3. Check that every API, worker and job revision runs the step 2 configuration and that no older revision is still active. Then, in the API container, run node scripts/content-rewrap.ts --dry-run; it must report no failures. Then run it without --dry-run.',
      '4. Verify: a second --dry-run reports pending: 0.',
      '5. If the platform login is on and PLATFORM_LOGIN_SUBJECT_KEY is not set, run node scripts/content-rewrap.ts --platform-login-subject-key in the API container, store what it prints as the Key Vault secret platform-login-subject-key and add that name to keyVaultSecretNames; deploy. Right before removing the old key, run --dry-run once more and confirm pending: 0. Only then remove the old key from keyVaultSecretNames, deploy, and disable its secret, keeping it until the platform backups older than the re-wrap have expired.',
    ].join('\n'),
  );
};

export const readJwk = (run: Run, vault: string, name: string): JsonWebKey => {
  const text = readSecret(run, vault, name);
  try {
    const jwk = JSON.parse(text) as JsonWebKey;
    createPrivateKey({ key: jwk, format: 'jwk' });
    return jwk;
  } catch {
    throw new Error(`${name} is not a JSON JWK`);
  }
};

const adminToken = async (map: KeyClassMap, deps: RotateDeps, issuer: string) => {
  const clientId = deps.env.MASKINPORTEN_ADMIN_CLIENT_ID ?? '';
  if (!clientId) throw new Error('MASKINPORTEN_ADMIN_CLIENT_ID is not set');
  const key = readJwk(deps.run, map.vault, map.maskinporten.adminKeySecret);
  const issuedAt = Math.floor(deps.now.getTime() / 1000);
  const assertion = signJwt(key, {
    aud: issuer,
    iss: clientId,
    scope: map.maskinporten.adminScope,
    iat: issuedAt,
    exp: issuedAt + 120,
    jti: randomUUID(),
  });
  const response = await deps.fetch(new URL('token', issuer), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!response.ok) throw new Error(`Maskinporten answered ${response.status} for the admin token`);
  const token = ((await response.json()) as { access_token?: string }).access_token;
  if (!token) throw new Error('Maskinporten sent no admin token');
  return token;
};

const rotateMaskinporten = async (
  secret: ClassifiedSecret,
  map: KeyClassMap,
  deps: RotateDeps,
  apply: boolean,
) => {
  const settings = map.maskinporten;
  const alg = jwkAlgorithm(settings.algorithm);
  if (!settings.accepted.includes(alg))
    throw new Error(
      `Maskinporten does not accept ${alg} yet (infra/key-classes.json, maskinporten.accepted)`,
    );
  const clientId = deps.env[secret.clientIdVariable ?? ''] ?? '';
  if (!clientId)
    throw new Error(`${secret.clientIdVariable ?? 'the client id variable'} is not set`);
  const issuer = deps.env.MASKINPORTEN_ISSUER ?? '';
  const selfService = settings.selfService[issuer];
  if (!selfService)
    throw new Error(`no self-service API known for MASKINPORTEN_ISSUER ${issuer || '(unset)'}`);
  const expires = expiryFor(deps.now, secret.maxAgeDays);
  deps.write(
    `${apply ? 'Rotating' : 'Would rotate'} ${secret.name}: a new ${settings.algorithm} key (${alg}) on client ${clientId} through ${selfService}, keeping the current key registered, then a new version expiring ${expires} and a restart of ${(secret.readers ?? []).join(', ') || 'no app'}.`,
  );
  const current = publicJwk(readJwk(deps.run, map.vault, secret.name));
  const token = await adminToken(map, deps, issuer);
  const jwksUrl = `${selfService}/clients/${encodeURIComponent(clientId)}/jwks`;
  const registered = await deps.fetch(jwksUrl, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  });
  if (!registered.ok)
    throw new Error(`the self-service API answered ${registered.status} listing the client's keys`);
  const body = (await registered.json()) as { keys?: { kid?: unknown }[] } | { kid?: unknown }[];
  const kids = (Array.isArray(body) ? body : (body.keys ?? []))
    .map((k) => k.kid)
    .filter((k): k is string => typeof k === 'string');
  const removed = kids.filter((kid) => kid !== current.kid);
  deps.write(
    `Registered on client ${clientId}: ${kids.join(', ') || 'no key'}. Keeping ${current.kid ?? 'the current key'} (in use, the current Key Vault version); removing ${removed.join(', ') || 'none'}.`,
  );
  if (!apply) return;
  const next = generateClientKey(settings.algorithm);
  const response = await deps.fetch(jwksUrl, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ keys: [current, publicJwk(next)] }),
  });
  if (!response.ok)
    throw new Error(`the self-service API answered ${response.status}; Key Vault is unchanged`);
  deps.write(`registered key ${next.kid ?? ''} on client ${clientId}`);
  setSecret(
    deps.run,
    map.vault,
    secret.name,
    JSON.stringify(next),
    expires,
    'application/jwk+json',
  );
  deps.write(`added a new version of ${secret.name}`);
  restartReaders(deps.run, map, secret.readers ?? [], deps.write);
};

export const rotate = async (
  argv: readonly string[],
  map: KeyClassMap,
  deps: RotateDeps,
): Promise<number> => {
  const apply = argv.includes('--apply');
  const names = argv.filter((a) => !a.startsWith('--'));
  const unknown = argv.filter((a) => a.startsWith('--') && a !== '--apply');
  if (names.length !== 1 || unknown.length > 0)
    throw new Error('usage: node scripts/key-rotate.ts <secret name> [--apply]');
  const secret = classify(map, names[0] as string);
  switch (secret.rotation) {
    case 'new-version':
      rotateNewVersion(secret, map, deps, apply);
      return 0;
    case 'rewrap':
      rotateMasterKey(secret, map, deps, apply);
      return 0;
    case 'maskinporten':
      await rotateMaskinporten(secret, map, deps, apply);
      return 0;
    default:
      deps.write(
        `genki cannot rotate ${secret.name} by itself: ${secret.reason ?? 'it is not in infra/key-classes.json.'}`,
      );
      return 1;
  }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = await rotate(process.argv.slice(2), loadKeyClassMap(), {
      run: runCommand,
      fetch,
      env: process.env,
      now: new Date(),
      write: (line) => console.log(line),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message.split('\n')[0] : 'the rotation failed');
    process.exitCode = 1;
  }
}
