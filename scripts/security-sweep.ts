// Merges, checks and seals the findings of the scheduled security sweep; only maintainers can open them.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  decapsulate,
  encapsulate,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PASSES = ['tenancy', 'rights', 'secrets'] as const;
export type Pass = (typeof PASSES)[number];

export interface Candidate {
  title: string;
  rule: string;
  invariant?: string;
  path: string;
  line: number;
  start_line?: number;
  problem: string;
  evidence: string;
}

export interface MergedCandidate extends Candidate {
  passes: Pass[];
}

export interface Finding extends Candidate {
  severity: 'Important' | 'Nit';
  abuser: string;
  reach: string;
  fix: string;
}

const FILE_LINE = /\.[A-Za-z]{1,8}:\d/;

export const hasEvidence = (c: Pick<Candidate, 'path' | 'line' | 'evidence'>) =>
  c.path.trim() !== '' && Number.isInteger(c.line) && c.line > 0 && FILE_LINE.test(c.evidence);

const range = (c: Candidate) => [c.start_line ?? c.line, c.line] as const;
const overlaps = (a: Candidate, b: Candidate) => {
  const [a1, a2] = range(a);
  const [b1, b2] = range(b);
  return a.path === b.path && a1 <= b2 && b1 <= a2;
};

export function mergeCandidates(
  outputs: Partial<Record<Pass, { candidates?: Candidate[] } | null>>,
): MergedCandidate[] {
  const merged: MergedCandidate[] = [];
  for (const pass of PASSES) {
    for (const c of outputs[pass]?.candidates ?? []) {
      if (!hasEvidence(c)) continue;
      const same = merged.find((m) => overlaps(m, c));
      if (!same) {
        merged.push({ ...c, passes: [pass] });
        continue;
      }
      if (!same.passes.includes(pass)) same.passes.push(pass);
      if (c.evidence.length > same.evidence.length) Object.assign(same, c, { passes: same.passes });
    }
  }
  return merged;
}

export const isReportable = (f: Finding) =>
  hasEvidence(f) && f.abuser.trim() !== '' && f.reach.trim() !== '';

export function confirmedFindings(output: { findings?: Finding[] } | null): Finding[] {
  const kept = (output?.findings ?? []).filter(isReportable);
  return kept.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'Important' ? -1 : 1));
}

export const STEPS = [
  'login',
  'tenancy',
  'tenancy_retry',
  'rights',
  'rights_retry',
  'secrets',
  'secrets_retry',
  'merge',
  'coordinate',
] as const;
const VERDICT_STEPS = ['keys', 'probe', ...STEPS, 'seal', 'store', 'fallback'] as const;
const OUTCOMES = ['success', 'failure', 'skipped', 'cancelled'] as const;
export type Outcome = (typeof OUTCOMES)[number];

function outcomesOf<S extends string>(
  outcomes: string,
  steps: readonly S[],
): Record<S, Outcome | null> {
  const pairs = new Map(
    outcomes
      .split(/\s+/)
      .filter(Boolean)
      .map((pair) => pair.split('=') as [string, string | undefined]),
  );
  return Object.fromEntries(
    steps.map((step) => {
      const outcome = pairs.get(step);
      return [step, OUTCOMES.find((o) => o === outcome) ?? null];
    }),
  ) as Record<S, Outcome | null>;
}

export const stepOutcomes = (outcomes: string) => outcomesOf(outcomes, STEPS);

const passOutcome = (o: Record<(typeof STEPS)[number], Outcome | null>, pass: Pass) => {
  const retry = o[`${pass}_retry`];
  return retry && retry !== 'skipped' ? retry : o[pass];
};

const modelSteps = (o: Record<(typeof STEPS)[number], Outcome | null>) => [
  ...PASSES.map((pass) => [pass, passOutcome(o, pass)] as const),
  ['coordinate', o.coordinate] as const,
];

const finished = (step: string, outcome: Outcome | null) =>
  outcome === 'success' || (step === 'coordinate' && outcome === 'skipped');

const missedSteps = (o: Record<(typeof STEPS)[number], Outcome | null>) =>
  modelSteps(o).filter(
    ([step, outcome]) =>
      !finished(step, outcome) || (step === 'coordinate' && o.merge !== 'success'),
  );

const mergeNote = (o: Record<(typeof STEPS)[number], Outcome | null>) =>
  o.merge === 'success' ? [] : [['merge', o.merge] as const];

export function unfinishedSteps(outcomes: string): string[] {
  const o = stepOutcomes(outcomes);
  return [...missedSteps(o), ...mergeNote(o)].map(([step]) => step);
}

export function verdict(outcomes: string): { ok: boolean; summary: string } {
  const o = outcomesOf(outcomes, VERDICT_STEPS);
  const steps = modelSteps(o);
  const missed = missedSteps(o);
  const setup = [
    ...(o.keys === 'success' ? [] : [`key check ${o.keys ?? 'did not run'}`]),
    ...(o.keys !== 'success' || o.probe === 'success'
      ? []
      : [`store check ${o.probe ?? 'did not run'}`]),
    ...(o.login === 'success' ? [] : [`Azure login ${o.login ?? 'did not run'}`]),
  ];
  const progress =
    `${steps.length - missed.length} of ${steps.length} steps finished` +
    [...missed, ...mergeNote(o)]
      .map(([step, outcome]) => `, ${step} ${outcome ?? 'did not run'}`)
      .join('');
  const sealed = o.seal === 'success';
  const stored = sealed && o.store === 'success';
  const summary =
    [...setup, progress].join('; ') +
    (stored
      ? '; findings sealed for the maintainers. See the security sweep section in docs/review.md to open them.'
      : sealed
        ? `; findings sealed but not stored (store ${o.store ?? 'did not run'})` +
          (o.fallback === 'success'
            ? ', kept as a sealed artifact of this run instead.'
            : ', and not kept anywhere.')
        : '; nothing was sealed.');
  return { ok: setup.length === 0 && missed.length === 0 && stored, summary };
}

export type Sealable = { confirmed: Finding[] } | { unconfirmed: MergedCandidate[] };

export function sealable(input: {
  coordinator: { findings?: Finding[] } | null;
  merged: MergedCandidate[] | null;
  passes: Partial<Record<Pass, { candidates?: unknown } | null>>;
}): Sealable {
  if (input.coordinator) return { confirmed: confirmedFindings(input.coordinator) };
  if (Array.isArray(input.merged)) return { unconfirmed: input.merged };
  return {
    unconfirmed: PASSES.flatMap((pass) => {
      const raw = input.passes[pass]?.candidates;
      return (Array.isArray(raw) ? raw : [])
        .filter((c): c is Candidate => typeof c === 'object' && c !== null)
        .map((c) => ({ ...c, passes: [pass] }));
    }),
  };
}

const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

const where = (c: Candidate) => {
  const start = Number(c.start_line);
  return `\`${text(c.path)}:${start && start < Number(c.line) ? `${start}-` : ''}${text(c.line)}\``;
};

const renderFinding = (f: Finding, i: number) =>
  `## ${i + 1}. ${f.severity}: ${f.title}\n\n` +
  `- **Where:** ${where(f)}\n` +
  `- **Rule:** ${f.rule}\n` +
  (f.invariant ? `- **Invariant:** ${f.invariant}\n` : '') +
  `- **Who could abuse it:** ${f.abuser}\n` +
  `- **How far it reaches:** ${f.reach}\n\n` +
  `${f.problem}\n\n**Evidence:** ${f.evidence}\n\n**Fix:** ${f.fix}\n`;

const renderCandidate = (c: MergedCandidate, i: number) =>
  `## ${i + 1}. Unconfirmed: ${text(c.title)}\n\n` +
  `- **Where:** ${where(c)}\n` +
  `- **Rule:** ${text(c.rule)}\n` +
  (c.invariant ? `- **Invariant:** ${text(c.invariant)}\n` : '') +
  `- **Found by:** ${c.passes.join(', ')}\n\n` +
  `${text(c.problem)}\n\n**Evidence:** ${text(c.evidence)}\n`;

export function report(
  found: Sealable,
  meta: { sha: string; runUrl: string; unfinished: string[] },
): string {
  const warning = meta.unfinished.length
    ? `**Incomplete:** ${meta.unfinished.join(', ')} did not finish, so this report may miss findings.\n\n`
    : '';
  const head = `# Security sweep at ${meta.sha.slice(0, 12)}\n\n${meta.runUrl}\n\n${warning}`;
  if ('confirmed' in found) {
    if (found.confirmed.length === 0) return `${head}No confirmed findings.\n`;
    return head + found.confirmed.map(renderFinding).join('\n');
  }
  if (found.unconfirmed.length === 0) return `${head}No candidates from the passes.\n`;
  return (
    head +
    '**Unconfirmed:** the coordinator did not finish, so these are the pass candidates it never checked. Verify each one before acting on it.\n\n' +
    found.unconfirmed.map(renderCandidate).join('\n')
  );
}

export const SEALED_SCHEMA = 'digdir.security-sweep.sealed/v2';

interface Suite {
  classical: 'x25519';
  postQuantum: 'ml-kem-1024';
  hash: 'sha256';
  aead: 'aes-256-gcm';
}

export const SUITES: Readonly<Record<number, Suite>> = {
  1: { classical: 'x25519', postQuantum: 'ml-kem-1024', hash: 'sha256', aead: 'aes-256-gcm' },
};
export const SEAL_FORMAT = 1;

export interface Sealed {
  schema: typeof SEALED_SCHEMA;
  format: number;
  recipients: { id: string; classical: string; postQuantum: string; key: string }[];
  iv: string;
  tag: string;
  data: string;
}

export interface HybridPublicKey {
  format: number;
  id: string;
  bytes: Buffer;
  classical: KeyObject;
  postQuantum: KeyObject;
}

const LABEL = 'digdir.security-sweep.seal';
const PUBLIC_ARMOR = 'GENKI SWEEP PUBLIC KEY';
const PRIVATE_ARMOR = 'GENKI SWEEP PRIVATE KEY';
const ARMOR = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;
const KEYGEN = 'node scripts/security-sweep.ts keygen ~/.config/genki/sweep.pem';

const armor = (label: string, bytes: Buffer) =>
  `-----BEGIN ${label}-----\n${(bytes.toString('base64').match(/.{1,64}/g) ?? []).join('\n')}\n-----END ${label}-----\n`;

const strictBase64 = (value: unknown, what: string) => {
  const text = typeof value === 'string' ? value : '';
  const bytes = Buffer.from(text, 'base64');
  if (text === '' || bytes.toString('base64') !== text)
    throw new Error(`${what} is not valid base64`);
  return bytes;
};

const suiteOf = (format: unknown) => {
  const suite = typeof format === 'number' ? SUITES[format] : undefined;
  if (!suite) throw new Error(`unknown sealed format ${String(format)}`);
  return suite;
};

const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};

const pack = (format: number, classical: Buffer, postQuantum: Buffer) =>
  Buffer.concat([
    Buffer.from([format]),
    u16(classical.length),
    classical,
    u16(postQuantum.length),
    postQuantum,
  ]);

function unpack(bytes: Buffer, what: string) {
  const fail = () => new Error(`${what} is damaged`);
  if (bytes.length < 5) throw fail();
  const format = bytes.readUInt8(0);
  const classicalEnd = 3 + bytes.readUInt16BE(1);
  if (classicalEnd + 2 > bytes.length) throw fail();
  const postQuantumEnd = classicalEnd + 2 + bytes.readUInt16BE(classicalEnd);
  if (postQuantumEnd !== bytes.length) throw fail();
  return {
    format,
    classical: bytes.subarray(3, classicalEnd),
    postQuantum: bytes.subarray(classicalEnd + 2, postQuantumEnd),
  };
}

const keyId = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

function hybridPublicKey(bytes: Buffer): HybridPublicKey {
  const parts = unpack(bytes, 'a sweep public key');
  const suite = suiteOf(parts.format);
  const classical = createPublicKey({ key: parts.classical, format: 'der', type: 'spki' });
  const postQuantum = createPublicKey({ key: parts.postQuantum, format: 'der', type: 'spki' });
  if (
    classical.asymmetricKeyType !== suite.classical ||
    postQuantum.asymmetricKeyType !== suite.postQuantum
  )
    throw new Error(`a sweep public key must hold ${suite.classical} and ${suite.postQuantum}`);
  return { format: parts.format, id: keyId(bytes), bytes, classical, postQuantum };
}

const keyKind = (label: string, body: string) => {
  if (label.includes('RSA')) return 'an RSA key';
  try {
    const type = createPublicKey(
      `-----BEGIN ${label}-----${body}-----END ${label}-----`,
    ).asymmetricKeyType;
    return type === 'rsa' ? 'an RSA key' : `a ${type ?? 'single-algorithm'} key`;
  } catch {
    return `a ${label}`;
  }
};

export function publicKeys(text: string): HybridPublicKey[] {
  const keys: HybridPublicKey[] = [];
  for (const [, label = '', body = ''] of text.matchAll(ARMOR)) {
    if (label !== PUBLIC_ARMOR)
      throw new Error(
        `every sweep key must be a hybrid X25519 + ML-KEM-1024 key, but ${keyKind(label, body)} was given. Generate one with \`${KEYGEN}\` and publish the public key it prints`,
      );
    keys.push(hybridPublicKey(strictBase64(body.replace(/\s+/g, ''), 'a sweep public key')));
  }
  if (keys.length === 0) throw new Error('no public key to seal the findings to');
  return keys;
}

export function generateKeys(format = SEAL_FORMAT): { publicKey: string; privateKey: string } {
  const suite = suiteOf(format);
  const classical = generateKeyPairSync(suite.classical);
  const postQuantum = generateKeyPairSync(suite.postQuantum);
  const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' });
  const pkcs8 = (k: KeyObject) => k.export({ type: 'pkcs8', format: 'der' });
  return {
    publicKey: armor(
      PUBLIC_ARMOR,
      pack(format, spki(classical.publicKey), spki(postQuantum.publicKey)),
    ),
    privateKey: armor(
      PRIVATE_ARMOR,
      pack(format, pkcs8(classical.privateKey), pkcs8(postQuantum.privateKey)),
    ),
  };
}

function keyEncryptionKey(
  suite: Suite,
  format: number,
  recipient: Buffer,
  shared: [Buffer, Buffer],
  ciphertexts: [Buffer, Buffer],
) {
  const transcript = createHash(suite.hash).update(recipient);
  for (const c of ciphertexts) transcript.update(c);
  const info = Buffer.concat([Buffer.from(LABEL), Buffer.from([format]), transcript.digest()]);
  return Buffer.from(hkdfSync(suite.hash, Buffer.concat(shared), Buffer.alloc(0), info, 32));
}

const IV_BYTES = 12;
const TAG_BYTES = 16;

function aeadSeal(suite: Suite, key: Buffer, plaintext: Buffer, aad: Buffer) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(suite.aead, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, data, tag: cipher.getAuthTag() };
}

function aeadOpen(suite: Suite, key: Buffer, iv: Buffer, data: Buffer, tag: Buffer, aad: Buffer) {
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES)
    throw new Error('the sealed file is damaged');
  const decipher = createDecipheriv(suite.aead, key, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

const header = (sealed: Pick<Sealed, 'schema' | 'format' | 'recipients'>) =>
  Buffer.from(
    JSON.stringify([
      sealed.schema,
      sealed.format,
      sealed.recipients.map((r) => [r.id, r.classical, r.postQuantum, r.key]),
    ]),
  );

const recipientAad = (format: number, id: string) => Buffer.from(`${LABEL}/${format}/${id}`);

export function seal(plaintext: string, keys: HybridPublicKey[]): Sealed {
  if (keys.length === 0) throw new Error('no public key to seal the findings to');
  const format = SEAL_FORMAT;
  const suite = suiteOf(format);
  if (keys.some((k) => k.format !== format))
    throw new Error(`every sweep key must be of format ${format}; generate one with \`${KEYGEN}\``);
  const dataKey = randomBytes(32);
  const recipients = keys.map((k) => {
    const classical = encapsulate(k.classical);
    const postQuantum = encapsulate(k.postQuantum);
    const kek = keyEncryptionKey(
      suite,
      format,
      k.bytes,
      [classical.sharedKey, postQuantum.sharedKey],
      [classical.ciphertext, postQuantum.ciphertext],
    );
    const wrapped = aeadSeal(suite, kek, dataKey, recipientAad(format, k.id));
    return {
      id: k.id,
      classical: classical.ciphertext.toString('base64'),
      postQuantum: postQuantum.ciphertext.toString('base64'),
      key: Buffer.concat([wrapped.iv, wrapped.data, wrapped.tag]).toString('base64'),
    };
  });
  const head = { schema: SEALED_SCHEMA, format, recipients } as const;
  const body = aeadSeal(suite, dataKey, Buffer.from(plaintext, 'utf8'), header(head));
  return {
    ...head,
    iv: body.iv.toString('base64'),
    tag: body.tag.toString('base64'),
    data: body.data.toString('base64'),
  };
}

const hasExactly = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join() === [...keys].sort().join();

function checkedSealed(sealed: unknown): Sealed {
  if (!hasExactly(sealed, ['schema', 'format', 'recipients', 'iv', 'tag', 'data']))
    throw new Error('this is not a sealed sweep report this script can open');
  if (sealed.schema !== SEALED_SCHEMA)
    throw new Error(
      `this sealed report is ${String(sealed.schema)}; only ${SEALED_SCHEMA} opens here`,
    );
  suiteOf(sealed.format);
  const recipients = sealed.recipients;
  if (
    !Array.isArray(recipients) ||
    !recipients.every(
      (r) =>
        hasExactly(r, ['id', 'classical', 'postQuantum', 'key']) &&
        Object.values(r).every((v) => typeof v === 'string'),
    )
  )
    throw new Error('the sealed file is damaged');
  return sealed as unknown as Sealed;
}

function privateKeys(text: string) {
  const [match, ...rest] = [...text.matchAll(ARMOR)];
  if (!match || rest.length > 0 || match[1] !== PRIVATE_ARMOR)
    throw new Error(`this is not a sweep private key; generate one with \`${KEYGEN}\``);
  const parts = unpack(
    strictBase64((match[2] ?? '').replace(/\s+/g, ''), 'the sweep private key'),
    'the sweep private key',
  );
  const suite = suiteOf(parts.format);
  const classical = createPrivateKey({ key: parts.classical, format: 'der', type: 'pkcs8' });
  const postQuantum = createPrivateKey({ key: parts.postQuantum, format: 'der', type: 'pkcs8' });
  if (
    classical.asymmetricKeyType !== suite.classical ||
    postQuantum.asymmetricKeyType !== suite.postQuantum
  )
    throw new Error(`the sweep private key must hold ${suite.classical} and ${suite.postQuantum}`);
  const spki = (k: KeyObject) => createPublicKey(k).export({ type: 'spki', format: 'der' });
  const bytes = pack(parts.format, spki(classical), spki(postQuantum));
  return { format: parts.format, suite, id: keyId(bytes), bytes, classical, postQuantum };
}

export function open(input: Sealed, privateKeyText: string): string {
  const sealed = checkedSealed(input);
  const suite = suiteOf(sealed.format);
  const key = privateKeys(privateKeyText);
  if (key.format !== sealed.format)
    throw new Error(`this key is format ${key.format}, the report is format ${sealed.format}`);
  const recipient = sealed.recipients.find((r) => r.id === key.id);
  if (!recipient) throw new Error('this key is not one the findings were sealed to');
  const ciphertexts: [Buffer, Buffer] = [
    strictBase64(recipient.classical, 'the sealed file'),
    strictBase64(recipient.postQuantum, 'the sealed file'),
  ];
  const kek = keyEncryptionKey(
    suite,
    sealed.format,
    key.bytes,
    [decapsulate(key.classical, ciphertexts[0]), decapsulate(key.postQuantum, ciphertexts[1])],
    ciphertexts,
  );
  const wrapped = strictBase64(recipient.key, 'the sealed file');
  const dataKey = aeadOpen(
    suite,
    kek,
    wrapped.subarray(0, IV_BYTES),
    wrapped.subarray(IV_BYTES, wrapped.length - TAG_BYTES),
    wrapped.subarray(wrapped.length - TAG_BYTES),
    recipientAad(sealed.format, key.id),
  );
  return aeadOpen(
    suite,
    dataKey,
    strictBase64(sealed.iv, 'the sealed file'),
    strictBase64(sealed.data, 'the sealed file'),
    strictBase64(sealed.tag, 'the sealed file'),
    header(sealed),
  ).toString('utf8');
}

export function storageAccount(name: string): string {
  if (!/^[a-z0-9]{3,24}$/.test(name))
    throw new Error(
      'no private store for the findings: set the repository variable SECURITY_SWEEP_STORAGE_ACCOUNT to the storage account that holds the security-sweep container',
    );
  return name;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function writerLogin(clientId: string, tenantId: string) {
  if (!GUID.test(clientId) || !GUID.test(tenantId))
    throw new Error(
      'no identity to store the findings with: set the repository variables SECURITY_SWEEP_WRITER_CLIENT_ID (the deploy output securitySweepWriterClientId) and SECURITY_SWEEP_TENANT_ID',
    );
  return { clientId, tenantId };
}

export interface ExecutionMessage {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  total_cost_usd?: number;
  duration_ms?: number;
  num_turns?: number;
  structured_output?: unknown;
}

export function structuredOutput<T>(execution: ExecutionMessage[] | null): T | null {
  const result = execution?.find((m) => m.type === 'result');
  if (result?.subtype !== 'success' || result.is_error) return null;
  return (result.structured_output as T | undefined) ?? null;
}

export function runRecord(input: {
  repo: string;
  sha: string;
  runId: string;
  model: string;
  startedAt: string;
  outcomes: string;
  executions: ExecutionMessage[][];
}) {
  const results = input.executions.map((e) => e.find((m) => m.type === 'result'));
  const sum = (pick: (r: ExecutionMessage) => number | undefined) =>
    results.reduce((total, r) => total + (r ? (pick(r) ?? 0) : 0), 0);
  return {
    schema: 'digdir.security-sweep.run/v1',
    repo: input.repo,
    sha: input.sha,
    run_id: input.runId,
    model: input.model,
    started_at: input.startedAt,
    steps_completed: results.filter(Boolean).length,
    steps: input.executions.length,
    duration_s: Math.round(sum((r) => r.duration_ms) / 1000),
    turns: sum((r) => r.num_turns),
    cost_usd: Math.round(sum((r) => r.total_cost_usd) * 100) / 100,
    outcomes: stepOutcomes(input.outcomes),
  };
}

const env = (k: string) => process.env[k] ?? '';
const parse = <T>(text: string): T | null => {
  try {
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
};
const readJson = <T>(path: string): T | null => {
  if (!path) return null;
  try {
    return parse<T>(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

const execution = (name: string) =>
  readJson<ExecutionMessage[]>(join(env('RUNNER_TEMP'), `sweep-${name}.json`));
const firstAttempts = () => PASSES.map((pass) => execution(pass));
const retries = () => PASSES.map((pass) => execution(`${pass}-retry`));
const passExecutions = () => {
  const [first, retry] = [firstAttempts(), retries()];
  return PASSES.map((_, i) => retry[i] ?? first[i] ?? null);
};
const passOutputs = () => {
  const executions = passExecutions();
  return Object.fromEntries(
    PASSES.map((pass, i) => [
      pass,
      structuredOutput<{ candidates?: Candidate[] }>(executions[i] ?? null),
    ]),
  );
};

function main(command: string | undefined, args: string[]) {
  if (command === 'keys') {
    publicKeys(env('SWEEP_PUBLIC_KEYS'));
    storageAccount(env('SWEEP_STORAGE_ACCOUNT'));
    writerLogin(env('SWEEP_WRITER_CLIENT_ID'), env('SWEEP_TENANT_ID'));
    return;
  }
  if (command === 'merge') {
    const merged = mergeCandidates(passOutputs());
    mkdirSync('.sweep', { recursive: true });
    writeFileSync('.sweep/candidates.json', JSON.stringify(merged, null, 2));
    console.log(`count=${merged.length}`);
    return;
  }
  if (command === 'seal') {
    const coordinator = readJson<ExecutionMessage[]>(env('COORDINATE_EXECUTION'));
    const found = sealable({
      coordinator: structuredOutput(coordinator),
      merged: readJson<MergedCandidate[]>('.sweep/candidates.json'),
      passes: passOutputs(),
    });
    const runUrl = `${env('GITHUB_SERVER_URL')}/${env('REPO')}/actions/runs/${env('GITHUB_RUN_ID')}`;
    const sealed = seal(
      report(found, { sha: env('SHA'), runUrl, unfinished: unfinishedSteps(env('OUTCOMES')) }),
      publicKeys(env('SWEEP_PUBLIC_KEYS')),
    );
    writeFileSync('security-sweep.sealed.json', JSON.stringify(sealed));
    const record = runRecord({
      repo: env('REPO'),
      sha: env('SHA'),
      runId: env('GITHUB_RUN_ID'),
      model: env('MODEL'),
      startedAt: env('STARTED_AT'),
      outcomes: env('OUTCOMES'),
      executions: [
        ...firstAttempts().map((e) => e ?? []),
        ...retries().filter((e) => e !== null),
        coordinator ?? [],
      ],
    });
    writeFileSync('security-sweep-run.json', JSON.stringify(record, null, 2));
    return;
  }
  if (command === 'verdict') {
    const { ok, summary } = verdict(env('OUTCOMES'));
    if (env('GITHUB_STEP_SUMMARY')) appendFileSync(env('GITHUB_STEP_SUMMARY'), `${summary}\n`);
    console.log(summary);
    if (!ok) process.exitCode = 1;
    return;
  }
  if (command === 'keygen') {
    const [keyPath] = args;
    if (!keyPath) throw new Error('usage: security-sweep.ts keygen <private-key-path>');
    const { publicKey, privateKey } = generateKeys();
    mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
    writeFileSync(keyPath, privateKey, { flag: 'wx', mode: 0o600 });
    process.stdout.write(publicKey);
    return;
  }
  if (command === 'open') {
    const [sealedPath, keyPath] = args;
    if (!sealedPath || !keyPath)
      throw new Error(
        'usage: security-sweep.ts open <security-sweep.sealed.json> <private-key-path>',
      );
    process.stdout.write(
      open(JSON.parse(readFileSync(sealedPath, 'utf8')) as Sealed, readFileSync(keyPath, 'utf8')),
    );
    return;
  }
  throw new Error(
    'usage: security-sweep.ts keys | merge | seal | verdict | keygen <key> | open <sealed> <key>',
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main(process.argv[2], process.argv.slice(3));
