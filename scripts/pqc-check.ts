import type { X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { connect } from 'node:tls';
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
  change?: string;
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
  change?: string;
}

export interface Report {
  checkedAt: string;
  runtime: { node: string; openssl: string; offersHybrid: boolean };
  hosts: HostResult[];
  issuers: IssuerResult[];
}

export interface Config {
  hosts: string[];
  issuers: string[];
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

const hostSummary = (h: HostResult) => (h.error ? `error` : `${h.group} ${h.leaf}`);
const issuerSummary = (i: IssuerResult) =>
  i.error
    ? 'error'
    : `${i.signingAlgs.join(',')} ${i.keys.map((k) => `${k.kty}/${k.alg ?? '?'}/${k.size ?? '?'}`).join(',')}`;

export const compare = (current: Report, previous?: Report): Report => {
  if (!previous) return current;
  const changeOf = (now: string, before?: string) =>
    before === undefined ? 'new' : before === now ? 'unchanged' : `was ${before}`;
  const hostsBefore = new Map(previous.hosts.map((h) => [h.host, hostSummary(h)]));
  const issuersBefore = new Map(previous.issuers.map((i) => [i.issuer, issuerSummary(i)]));
  return {
    ...current,
    hosts: current.hosts.map((h) => ({
      ...h,
      change: changeOf(hostSummary(h), hostsBefore.get(h.host)),
    })),
    issuers: current.issuers.map((i) => ({
      ...i,
      change: changeOf(issuerSummary(i), issuersBefore.get(i.issuer)),
    })),
  };
};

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
    '| Host | Key exchange | Leaf key | Verdict | Change |',
    '| --- | --- | --- | --- | --- |',
    ...report.hosts.map(
      (h) =>
        `| ${h.host} | ${h.group ?? h.error ?? ''} | ${h.leaf ?? ''} | ${h.verdict} | ${h.change ?? 'first run'} |`,
    ),
    '',
    '| Issuer | Signing algs | JWKS keys | Verdict | Change |',
    '| --- | --- | --- | --- | --- |',
    ...report.issuers.map(
      (i) =>
        `| ${i.issuer} | ${i.error ?? algsCell(i)} | ${i.keys.map((k) => [k.kty, k.alg, k.size].filter(Boolean).join(' ')).join(', ')} | ${i.verdict} | ${i.change ?? 'first run'} |`,
    ),
  ].join('\n');
};

export const run = async (
  config: Config,
  deps: Deps,
  previous?: Report,
): Promise<{ report: Report; exitCode: number }> => {
  const offered = offersHybrid(await deps.clientHello());
  const [hosts, issuers] = await Promise.all([
    Promise.all(config.hosts.map((h) => probeHost(h, deps.handshake))),
    Promise.all(config.issuers.map((i) => probeIssuer(i, deps.fetch))),
  ]);
  const report = compare(
    {
      checkedAt: deps.now().toISOString(),
      runtime: {
        node: process.version,
        openssl: process.versions.openssl ?? '?',
        offersHybrid: offered,
      },
      hosts,
      issuers,
    },
    previous,
  );
  return { report, exitCode: offered ? 0 : 1 };
};

const messageOf = (error: unknown) =>
  error instanceof Error ? ((error as { code?: string }).code ?? error.message) : String(error);

const option = (name: string) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(
    readFileSync(option('--config') ?? join(import.meta.dirname, 'pqc-check.json'), 'utf8'),
  ) as Config;
  const previousPath = option('--previous');
  const previous =
    previousPath && existsSync(previousPath)
      ? (JSON.parse(readFileSync(previousPath, 'utf8')) as Report)
      : undefined;
  const { report, exitCode } = await run(
    config,
    {
      clientHello: captureClientHello,
      handshake: tlsHandshake,
      fetch: globalThis.fetch,
      now: () => new Date(),
    },
    previous,
  );
  const out = option('--out');
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(markdown(report));
  process.exitCode = exitCode;
}
