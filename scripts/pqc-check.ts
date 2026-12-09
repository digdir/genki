import type { X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export type Verdict = 'quantum-safe' | 'classical' | 'error';

export const hybridGroup = 'X25519MLKEM768';
const hybridGroupId = 0x11ec;
const timeoutMs = 15_000;

export interface Handshake {
  protocol: string | null;
  group?: string;
  leaf?: string;
}

export interface HostResult extends Partial<Handshake> {
  host: string;
  verdict: Verdict;
  leafVerdict?: Verdict;
  error?: string;
}

export interface KeyResult {
  kid?: string;
  kty: string;
  alg?: string;
  size?: string;
  verdict: Verdict;
}

export interface IssuerResult {
  issuer: string;
  signingAlgs: string[];
  clientAssertionAlgs?: string[];
  keys: KeyResult[];
  verdict: Verdict;
  error?: string;
}

export interface WatchResult {
  id: string;
  url: string;
  value?: string;
  error?: string;
}

export interface Report {
  checkedAt: string;
  runtime: { node: string; openssl: string; offersHybrid: boolean };
  hosts: HostResult[];
  issuers: IssuerResult[];
  watches?: WatchResult[];
}

export interface Watch {
  id: string;
  url: string;
  contains?: string;
}

export interface Config {
  hosts: string[];
  issuers: string[];
  watches?: Watch[];
}

export interface Expected {
  hosts: Record<string, { group?: string; leaf?: string }>;
  issuers: Record<string, { algs: string[]; keys: string[] }>;
  watches: Record<string, string>;
  knownGaps?: { what: string; why: string }[];
}

export interface Difference {
  kind: 'host' | 'issuer' | 'watch';
  id: string;
  expected: string;
  actual: string;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface Deps {
  clientHello: () => Promise<Buffer>;
  handshake: (host: string) => Promise<Handshake>;
  fetch: Fetch;
  now: () => Date;
}

export const groupVerdict = (group?: string): Verdict =>
  group ? (/MLKEM/i.test(group) ? 'quantum-safe' : 'classical') : 'error';

export const algVerdict = (alg?: string): Verdict =>
  alg && /^ML-DSA/i.test(alg) ? 'quantum-safe' : 'classical';

export const leafOf = (cert: Pick<X509Certificate, 'publicKey'>): string => {
  const key = cert.publicKey;
  const type = key.asymmetricKeyType ?? 'unknown';
  const details = key.asymmetricKeyDetails ?? {};
  if (type === 'rsa' || type === 'rsa-pss') return `RSA ${details.modulusLength ?? '?'}`;
  if (type === 'ec') return `EC ${details.namedCurve ?? '?'}`;
  return type.toUpperCase();
};

export const readHandshake = (socket: {
  getProtocol(): string | null;
  getEphemeralKeyInfo(): { name?: string; type?: string } | object | null;
  getPeerX509Certificate(): Pick<X509Certificate, 'publicKey'> | undefined;
}): Handshake => {
  const info = (socket.getEphemeralKeyInfo() ?? {}) as { name?: string; type?: string };
  const cert = socket.getPeerX509Certificate();
  let leaf: string | undefined;
  try {
    leaf = cert ? leafOf(cert) : undefined;
  } catch {
    leaf = 'unreadable';
  }
  return { protocol: socket.getProtocol(), group: info.name ?? info.type, leaf };
};

const tlsHandshake = (host: string): Promise<Handshake> =>
  new Promise((resolve, reject) => {
    const socket = connect(
      { host, port: 443, servername: host, minVersion: 'TLSv1.3', timeout: timeoutMs },
      () => {
        const result = readHandshake(socket);
        socket.end();
        resolve(result);
      },
    );
    socket.on('error', reject);
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error('timeout'));
    });
  });

export const probeHost = async (
  host: string,
  handshake: Deps['handshake'],
): Promise<HostResult> => {
  try {
    const found = await handshake(host);
    return {
      host,
      ...found,
      verdict: groupVerdict(found.group),
      leafVerdict: algVerdict(found.leaf),
    };
  } catch (error) {
    return { host, protocol: null, verdict: 'error', error: messageOf(error) };
  }
};

export const keyOf = (jwk: Record<string, unknown>): KeyResult => {
  const kty = String(jwk.kty ?? '?');
  const alg = typeof jwk.alg === 'string' ? jwk.alg : undefined;
  let size: string | undefined;
  if (kty === 'RSA' && typeof jwk.n === 'string')
    size = String(Buffer.from(jwk.n, 'base64url').length * 8);
  else if (typeof jwk.crv === 'string') size = jwk.crv;
  else if (kty === 'AKP') size = alg;
  const verdict =
    kty === 'AKP' || algVerdict(alg) === 'quantum-safe' ? 'quantum-safe' : 'classical';
  return {
    ...(typeof jwk.kid === 'string' ? { kid: jwk.kid } : {}),
    kty,
    ...(alg ? { alg } : {}),
    ...(size ? { size } : {}),
    verdict,
  };
};

const stringsOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

const getJson = async (fetch: Fetch, url: string): Promise<Record<string, unknown>> => {
  if (!url.startsWith('https://')) throw new Error(`not https: ${url}`);
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`${response.status} from ${url}`);
  return (await response.json()) as Record<string, unknown>;
};

export const probeIssuer = async (issuer: string, fetch: Fetch): Promise<IssuerResult> => {
  try {
    const base = issuer.replace(/\/$/, '');
    const discovery = await getJson(fetch, `${base}/.well-known/openid-configuration`).catch(() =>
      getJson(fetch, `${base}/.well-known/oauth-authorization-server`),
    );
    const signingAlgs = stringsOf(discovery.id_token_signing_alg_values_supported);
    const clientAssertionAlgs = stringsOf(
      discovery.token_endpoint_auth_signing_alg_values_supported,
    );
    const jwks = await getJson(fetch, String(discovery.jwks_uri ?? ''));
    const keys = (Array.isArray(jwks.keys) ? (jwks.keys as Record<string, unknown>[]) : []).map(
      keyOf,
    );
    const safe =
      keys.some((k) => k.verdict === 'quantum-safe') ||
      signingAlgs.some((a) => algVerdict(a) === 'quantum-safe');
    return {
      issuer,
      signingAlgs,
      ...(clientAssertionAlgs.length ? { clientAssertionAlgs } : {}),
      keys,
      verdict: safe ? 'quantum-safe' : 'classical',
    };
  } catch (error) {
    return { issuer, signingAlgs: [], keys: [], verdict: 'error', error: messageOf(error) };
  }
};

export const helloGroups = (record: Buffer): number[] => {
  if (record[0] !== 0x16 || record[5] !== 0x01) throw new Error('not a TLS ClientHello');
  let at = 9 + 2 + 32;
  at += 1 + record.readUInt8(at);
  at += 2 + record.readUInt16BE(at);
  at += 1 + record.readUInt8(at);
  const end = at + 2 + record.readUInt16BE(at);
  at += 2;
  while (at + 4 <= end) {
    const type = record.readUInt16BE(at);
    const length = record.readUInt16BE(at + 2);
    if (type === 0x000a) {
      const groups: number[] = [];
      const listEnd = at + 6 + record.readUInt16BE(at + 4);
      for (let g = at + 6; g + 2 <= listEnd; g += 2) groups.push(record.readUInt16BE(g));
      return groups;
    }
    at += 4 + length;
  }
  return [];
};

export const offersHybrid = (record: Buffer): boolean =>
  helloGroups(record).includes(hybridGroupId);

const captureClientHello = (): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const server = createServer((peer) => {
      let received = Buffer.alloc(0);
      peer.on('data', (chunk: Buffer) => {
        received = Buffer.concat([received, chunk]);
        if (received.length >= 5 && received.length >= 5 + received.readUInt16BE(3)) {
          peer.destroy();
          server.close();
          resolve(received);
        }
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      const client = connect({ host: '127.0.0.1', port, servername: 'localhost' });
      client.on('error', () => undefined);
    });
  });

const algsCell = (i: IssuerResult) =>
  i.signingAlgs.length || !i.clientAssertionAlgs
    ? i.signingAlgs.join(', ')
    : `client assertions: ${i.clientAssertionAlgs.join(', ')}`;

export const markdown = (report: Report): string => {
  const { node, openssl, offersHybrid: offered } = report.runtime;
  const safe = report.hosts.filter((h) => h.verdict === 'quantum-safe').length;
  return [
    '## Post-quantum check',
    '',
    `${report.checkedAt}. Our client (Node ${node}, OpenSSL ${openssl}) offers ${hybridGroup}: ${offered ? 'yes' : '**no**'}. ${safe} of ${report.hosts.length} hosts agree a hybrid ML-KEM group.`,
    '',
    '| Host | Key exchange | Leaf key | Verdict |',
    '| --- | --- | --- | --- |',
    ...report.hosts.map(
      (h) => `| ${h.host} | ${h.group ?? h.error ?? ''} | ${h.leaf ?? ''} | ${h.verdict} |`,
    ),
    '',
    '| Issuer | Signing algs | JWKS keys | Verdict |',
    '| --- | --- | --- | --- |',
    ...report.issuers.map(
      (i) =>
        `| ${i.issuer} | ${i.error ?? algsCell(i)} | ${i.keys.map((k) => [k.kty, k.alg, k.size].filter(Boolean).join(' ')).join(', ')} | ${i.verdict} |`,
    ),
    ...(report.watches?.length
      ? [
          '',
          '| Watched page | Value |',
          '| --- | --- |',
          ...report.watches.map((w) => `| [${w.id}](${w.url}) | ${w.value ?? w.error} |`),
        ]
      : []),
  ].join('\n');
};

export const pageText = (html: string): string => {
  const start = html.indexOf('<article');
  const end = html.indexOf('</main>', Math.max(start, 0));
  const content = html.slice(start === -1 ? 0 : start, end === -1 ? undefined : end);
  return content
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

export const watchValue = (watch: Watch, text: string): string =>
  watch.contains === undefined
    ? `sha256:${createHash('sha256').update(pageText(text)).digest('hex')}`
    : text.includes(watch.contains)
      ? 'still says it'
      : 'no longer says it';

export const probeWatch = async (watch: Watch, fetch: Fetch): Promise<WatchResult> => {
  try {
    if (!watch.url.startsWith('https://')) throw new Error(`not https: ${watch.url}`);
    const response = await fetch(watch.url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`${response.status} from ${watch.url}`);
    return { id: watch.id, url: watch.url, value: watchValue(watch, await response.text()) };
  } catch (error) {
    return { id: watch.id, url: watch.url, error: messageOf(error) };
  }
};

const keyLabel = (k: KeyResult) => [k.kty, k.size].filter(Boolean).join(' ');

export const expectedFrom = (report: Report, knownGaps: Expected['knownGaps'] = []): Expected => ({
  hosts: Object.fromEntries(
    report.hosts.filter((h) => !h.error).map((h) => [h.host, { group: h.group, leaf: h.leaf }]),
  ),
  issuers: Object.fromEntries(
    report.issuers
      .filter((i) => !i.error)
      .map((i) => [
        i.issuer,
        { algs: [...i.signingAlgs].sort(), keys: [...new Set(i.keys.map(keyLabel))].sort() },
      ]),
  ),
  watches: Object.fromEntries(
    (report.watches ?? []).filter((w) => w.value).map((w) => [w.id, w.value as string]),
  ),
  knownGaps,
});

export const differences = (report: Report, expected: Expected): Difference[] => {
  const found: Difference[] = [];
  const add = (kind: Difference['kind'], id: string, want: string | undefined, got: string) => {
    if (want !== got) found.push({ kind, id, expected: want ?? 'not listed', actual: got });
  };
  for (const h of report.hosts) {
    if (h.error) continue;
    const want = expected.hosts[h.host];
    add('host', h.host, want && `${want.group} ${want.leaf}`, `${h.group} ${h.leaf}`);
  }
  for (const i of report.issuers) {
    if (i.error) continue;
    const want = expected.issuers[i.issuer];
    const got = expectedFrom({ ...report, hosts: [], issuers: [i], watches: [] }).issuers[i.issuer];
    const text = (e?: { algs: string[]; keys: string[] }) =>
      e && `algs ${e.algs.join(', ') || 'none'}; keys ${e.keys.join(', ') || 'none'}`;
    add('issuer', i.issuer, text(want), text(got) as string);
  }
  for (const w of report.watches ?? []) {
    if (w.error || !w.value) continue;
    add('watch', w.id, expected.watches[w.id], w.value);
  }
  return found;
};

const differencesTable = (found: Difference[]) => [
  '| What | Expected | Now |',
  '| --- | --- | --- |',
  ...found.map((d) => `| ${d.kind} ${d.id} | ${d.expected} | ${d.actual} |`),
];

export const run = async (
  config: Config,
  deps: Deps,
): Promise<{ report: Report; exitCode: number }> => {
  const offered = offersHybrid(await deps.clientHello());
  const [hosts, issuers, watches] = await Promise.all([
    Promise.all(config.hosts.map((h) => probeHost(h, deps.handshake))),
    Promise.all(config.issuers.map((i) => probeIssuer(i, deps.fetch))),
    Promise.all((config.watches ?? []).map((w) => probeWatch(w, deps.fetch))),
  ]);
  const report: Report = {
    checkedAt: deps.now().toISOString(),
    runtime: {
      node: process.version,
      openssl: process.versions.openssl ?? '?',
      offersHybrid: offered,
    },
    hosts,
    issuers,
    watches,
  };
  return { report, exitCode: offered ? 0 : 1 };
};

export const issueTitle = 'Post-quantum check: providers differ from the expected state';
export const issueLabel = 'post-quantum';

export const issueBody = (found: Difference[], runUrl?: string) =>
  [
    `The weekly post-quantum check found ${found.length} ${found.length === 1 ? 'difference' : 'differences'} from \`scripts/pqc-check.expected.json\`. Better is what we wait for; worse needs a look.`,
    '',
    ...differencesTable(found),
    '',
    ...(runUrl ? [`Run: ${runUrl}`, ''] : []),
    'When this is the new normal, update the expected state with `node scripts/pqc-check.ts --write-expected scripts/pqc-check.expected.json` and update docs/security/crypto-inventory.md. The next run closes this issue.',
  ].join('\n');

type IssueAction = 'open' | 'update' | 'close' | 'none';

export const issueAction = (found: Difference[], open?: number): IssueAction =>
  found.length ? (open ? 'update' : 'open') : open ? 'close' : 'none';

export const syncIssue = async (options: {
  found: Difference[];
  repo: string;
  token: string;
  fetch: Fetch;
  runUrl?: string;
}): Promise<IssueAction> => {
  const { found, repo, token, fetch, runUrl } = options;
  const api = async (path: string, method = 'GET', body?: unknown, allow: number[] = []) => {
    const response = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok && !allow.includes(response.status))
      throw new Error(`GitHub ${method} ${path}: ${response.status}`);
    return response.status === 204 ? undefined : ((await response.json()) as unknown);
  };
  const issues = (await api(
    `/repos/${repo}/issues?labels=${issueLabel}&state=open&per_page=10`,
  )) as { number: number; title: string; pull_request?: unknown }[];
  const open = issues.find((i) => !i.pull_request && i.title === issueTitle)?.number;
  const action = issueAction(found, open);
  if (action === 'open') {
    await api(
      `/repos/${repo}/labels`,
      'POST',
      { name: issueLabel, color: '5319E7', description: 'The weekly post-quantum check' },
      [422],
    );
    await api(`/repos/${repo}/issues`, 'POST', {
      title: issueTitle,
      body: issueBody(found, runUrl),
      labels: [issueLabel],
    });
  } else if (action === 'update') {
    await api(`/repos/${repo}/issues/${open}`, 'PATCH', { body: issueBody(found, runUrl) });
  } else if (action === 'close') {
    await api(`/repos/${repo}/issues/${open}/comments`, 'POST', {
      body: 'Every host, issuer and watched page matches the expected state again.',
    });
    await api(`/repos/${repo}/issues/${open}`, 'PATCH', { state: 'closed' });
  }
  return action;
};

const messageOf = (error: unknown) =>
  error instanceof Error ? ((error as { code?: string }).code ?? error.message) : String(error);

const option = (name: string) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
};

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const expectedPath = option('--expected') ?? join(import.meta.dirname, 'pqc-check.expected.json');
  if (process.argv[2] === 'issue') {
    const { GITHUB_TOKEN, GITHUB_REPOSITORY, PQC_RUN_URL } = process.env;
    if (!GITHUB_TOKEN || !GITHUB_REPOSITORY)
      throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required');
    const report = readJson<Report>(option('--report') ?? 'pqc/report.json');
    const action = await syncIssue({
      found: differences(report, readJson<Expected>(expectedPath)),
      repo: GITHUB_REPOSITORY,
      token: GITHUB_TOKEN,
      fetch: globalThis.fetch,
      ...(PQC_RUN_URL ? { runUrl: PQC_RUN_URL } : {}),
    });
    console.log(`issue: ${action}`);
  } else {
    const config = readJson<Config>(
      option('--config') ?? join(import.meta.dirname, 'pqc-check.json'),
    );
    const { report, exitCode } = await run(config, {
      clientHello: captureClientHello,
      handshake: tlsHandshake,
      fetch: globalThis.fetch,
      now: () => new Date(),
    });
    const out = option('--out');
    if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    const writeExpected = option('--write-expected');
    if (writeExpected) {
      let gaps: Expected['knownGaps'] = [];
      try {
        gaps = readJson<Expected>(writeExpected).knownGaps;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      writeFileSync(writeExpected, `${JSON.stringify(expectedFrom(report, gaps), null, 2)}\n`);
    }
    const found = differences(report, readJson<Expected>(expectedPath));
    console.log(markdown(report));
    console.log(
      [
        '',
        '### Against the expected state',
        '',
        ...(found.length ? differencesTable(found) : ['No differences.']),
      ].join('\n'),
    );
    process.exitCode = exitCode;
  }
}
