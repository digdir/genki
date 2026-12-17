import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  confirmedFindings,
  hasEvidence,
  mergeCandidates,
  generateKeys,
  open,
  publicKeys,
  report,
  runRecord,
  SEAL_FORMAT,
  seal,
  sealable,
  stepOutcomes,
  structuredOutput,
  SUITES,
  unfinishedSteps,
  verdict,
  type Candidate,
  type Finding,
  type Sealed,
} from './security-sweep.ts';

const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  title: 'Route skips the tenant check',
  rule: 'let one tenant read or change',
  path: 'apps/api/src/a.ts',
  line: 40,
  problem: 'The second route reads rows of any tenant.',
  evidence: 'apps/api/src/a.ts:40 reads without the tenant',
  ...over,
});

const finding = (over: Partial<Finding> = {}): Finding => ({
  ...candidate(),
  severity: 'Important',
  abuser: 'a person in one organisation',
  reach: "another organisation's runs",
  fix: 'Check the tenant on the route.',
  ...over,
});

const rsa = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

describe('candidates from the passes', () => {
  it('drops a candidate without a file and line in its evidence', () => {
    expect(hasEvidence(candidate())).toBe(true);
    expect(hasEvidence(candidate({ evidence: 'the name suggests it is unchecked' }))).toBe(false);
    expect(hasEvidence(candidate({ line: 0 }))).toBe(false);
    expect(hasEvidence(candidate({ path: ' ' }))).toBe(false);
  });

  it('checks evidence in linear time on a long adversarial string', () => {
    const started = performance.now();
    hasEvidence(candidate({ evidence: `${'a.'.repeat(200_000)}a` }));
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('merges the same problem found by two passes into one, keeping the fuller evidence', () => {
    const merged = mergeCandidates({
      tenancy: { candidates: [candidate()] },
      rights: {
        candidates: [
          candidate({
            start_line: 38,
            line: 41,
            evidence: 'apps/api/src/a.ts:40 reads without the tenant, and b.ts:12 calls it',
          }),
          candidate({ path: 'apps/api/src/b.ts', line: 7, evidence: 'apps/api/src/b.ts:7' }),
        ],
      },
      secrets: null,
    });
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      passes: ['tenancy', 'rights'],
      evidence: 'apps/api/src/a.ts:40 reads without the tenant, and b.ts:12 calls it',
    });
    expect(merged[1]?.passes).toEqual(['rights']);
  });

  it('keeps going when a pass returned nothing', () => {
    expect(mergeCandidates({ tenancy: null, rights: {}, secrets: { candidates: [] } })).toEqual([]);
  });
});

describe('confirmed findings', () => {
  it('drops a finding that does not say who could abuse it or how far it reaches', () => {
    const kept = confirmedFindings({
      findings: [finding(), finding({ abuser: '' }), finding({ reach: ' ' })],
    });
    expect(kept).toHaveLength(1);
  });

  it('drops a finding without file and line evidence, also after the coordinator', () => {
    expect(confirmedFindings({ findings: [finding({ evidence: 'trust me' })] })).toEqual([]);
  });

  it('lists Important findings first', () => {
    const kept = confirmedFindings({
      findings: [finding({ severity: 'Nit', title: 'n' }), finding({ title: 'i' })],
    });
    expect(kept.map((f) => f.title)).toEqual(['i', 'n']);
  });

  it('says the report may miss findings when a pass or the coordinator did not finish', () => {
    expect(
      unfinishedSteps(
        'tenancy=success rights=failure secrets=skipped merge=success coordinate=skipped',
      ),
    ).toEqual(['rights', 'secrets']);
    expect(
      unfinishedSteps(
        'tenancy=failure tenancy_retry=success rights=failure rights_retry=failure secrets=success secrets_retry=skipped merge=success coordinate=success',
      ),
    ).toEqual(['rights']);
    const text = report(
      { confirmed: [] },
      { sha: 'a'.repeat(40), runUrl: 'u', unfinished: ['rights'] },
    );
    expect(text).toContain('rights did not finish');
    expect(text).toContain('No confirmed findings.');
  });

  it('warns in the sealed report that findings may be missing when the merge failed', () => {
    expect(
      unfinishedSteps(
        'tenancy=success rights=success secrets=success merge=failure coordinate=skipped',
      ),
    ).toEqual(['coordinate', 'merge']);
  });

  it('writes who could abuse each finding and how far it reaches into the report', () => {
    const text = report({ confirmed: [finding()] }, { sha: 'abc', runUrl: 'u', unfinished: [] });
    expect(text).toContain('**Who could abuse it:** a person in one organisation');
    expect(text).toContain("**How far it reaches:** another organisation's runs");
    expect(text).toContain('`apps/api/src/a.ts:40`');
  });
});

describe('what is sealed when the coordinator did not finish', () => {
  const meta = { sha: 'abc', runUrl: 'u', unfinished: ['coordinate'] };

  it("seals the coordinator's confirmed findings when it finished", () => {
    const found = sealable({
      coordinator: { findings: [finding({ title: 'confirmed one' })] },
      merged: [{ ...candidate({ title: 'raw one' }), passes: ['tenancy'] }],
      passes: {},
    });
    expect(found).toEqual({ confirmed: [finding({ title: 'confirmed one' })] });
  });

  it('seals the pass candidates as unconfirmed when the coordinator did not finish', () => {
    const found = sealable({
      coordinator: null,
      merged: [{ ...candidate(), passes: ['tenancy', 'secrets'] }],
      passes: {},
    });
    const text = report(found, meta);
    expect(text).toContain('**Incomplete:** coordinate did not finish');
    expect(text).toContain('**Unconfirmed:** the coordinator did not finish');
    expect(text).toContain('## 1. Unconfirmed: Route skips the tenant check');
    expect(text).toContain('- **Found by:** tenancy, secrets');
    expect(text).toContain('**Evidence:** apps/api/src/a.ts:40 reads without the tenant');
    expect(text).not.toContain('No confirmed findings');
  });

  it("seals each pass's raw candidates that parsed when the merge failed", () => {
    const found = sealable({
      coordinator: null,
      merged: null,
      passes: {
        tenancy: { candidates: [candidate({ evidence: 'no file and line' }), 'not a candidate'] },
        rights: null,
        secrets: { candidates: [{ title: 'Half a candidate' } as Candidate] },
      },
    });
    const text = report(found, { ...meta, unfinished: ['coordinate', 'merge'] });
    expect(text).toContain('## 1. Unconfirmed: Route skips the tenant check');
    expect(text).toContain('**Evidence:** no file and line');
    expect(text).toContain('- **Found by:** tenancy');
    expect(text).toContain('## 2. Unconfirmed: Half a candidate');
    expect(text).toContain('- **Found by:** secrets');
  });
});

describe('sealing the findings', () => {
  const alice = generateKeys();
  const bob = generateKeys();

  const flip = (b64: string) => {
    const bytes = Buffer.from(b64, 'base64');
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
    return bytes.toString('base64');
  };

  it("a finding sealed to a hybrid key opens only with that recipient's private key", () => {
    const sealed = seal('secret report', publicKeys(`${alice.publicKey}\n${bob.publicKey}`));
    expect(open(sealed, alice.privateKey)).toBe('secret report');
    expect(open(sealed, bob.privateKey)).toBe('secret report');
    expect(() => open(sealed, generateKeys().privateKey)).toThrow(
      'not one the findings were sealed to',
    );
    expect(JSON.stringify(sealed)).not.toContain('secret report');
  });

  it('an RSA-only recipient key is refused, naming the hybrid key to generate', () => {
    const refusal = /hybrid X25519 \+ ML-KEM-1024 key, but an RSA key was given.*keygen/;
    expect(() => publicKeys(rsa().publicKey)).toThrow(refusal);
    expect(() => publicKeys(`${alice.publicKey}\n${rsa().publicKey}`)).toThrow(refusal);
    const pqOnly = generateKeyPairSync('ml-kem-1024').publicKey.export({
      type: 'spki',
      format: 'pem',
    });
    expect(() => publicKeys(String(pqOnly))).toThrow('a ml-kem-1024 key was given');
    expect(() => publicKeys('')).toThrow('no public key');
  });

  it('a sweep public key holding X25519 only, or ML-KEM only, is refused', () => {
    const spki = (type: 'x25519' | 'ml-kem-1024') =>
      generateKeyPairSync(type as 'x25519').publicKey.export({ type: 'spki', format: 'der' });
    const part = (der: Buffer) => {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(der.length);
      return Buffer.concat([length, der]);
    };
    const armored = (...parts: Buffer[]) =>
      `-----BEGIN GENKI SWEEP PUBLIC KEY-----\n${Buffer.concat([Buffer.from([SEAL_FORMAT]), ...parts.map(part)]).toString('base64')}\n-----END GENKI SWEEP PUBLIC KEY-----\n`;
    const x25519 = spki('x25519');
    const mlkem = spki('ml-kem-1024');
    expect(() => publicKeys(armored(x25519, mlkem))).not.toThrow();
    for (const key of [armored(x25519, x25519), armored(mlkem, mlkem)])
      expect(() => publicKeys(key)).toThrow('must hold x25519 and ml-kem-1024');
    for (const key of [armored(x25519), armored(mlkem), armored(x25519, Buffer.alloc(0))])
      expect(() => publicKeys(key)).toThrow();
  });

  it('tampering with any part of the envelope fails to open', () => {
    const sealed = seal('secret report', publicKeys(`${alice.publicKey}\n${bob.publicKey}`));
    const [first, second] = sealed.recipients;
    if (!first || !second) throw new Error('expected two recipients');
    const tampered: Sealed[] = [
      { ...sealed, iv: flip(sealed.iv) },
      { ...sealed, tag: flip(sealed.tag) },
      { ...sealed, data: flip(sealed.data) },
      { ...sealed, data: `${sealed.data} ` },
      { ...sealed, recipients: [first] },
      { ...sealed, recipients: [second, first] },
      ...(['id', 'classical', 'postQuantum', 'key'] as const).flatMap((field) => [
        { ...sealed, recipients: [{ ...first, [field]: flip(first[field]) }, second] },
        { ...sealed, recipients: [first, { ...second, [field]: flip(second[field]) }] },
      ]),
      { ...sealed, schema: 'digdir.security-sweep.sealed/v1' as Sealed['schema'] },
      { ...sealed, extra: 'x' } as Sealed,
    ];
    for (const changed of tampered) expect(() => open(changed, alice.privateKey)).toThrow();
  });

  it('the envelope carries its format byte, and an unknown byte is refused', () => {
    const sealed = seal('secret report', publicKeys(alice.publicKey));
    expect(sealed.format).toBe(SEAL_FORMAT);
    expect(SUITES[SEAL_FORMAT]).toEqual({
      classical: 'x25519',
      postQuantum: 'ml-kem-1024',
      hash: 'sha256',
      aead: 'aes-256-gcm',
    });
    for (const format of [0, 2, 255, '1'])
      expect(() => open({ ...sealed, format } as Sealed, alice.privateKey)).toThrow(
        'unknown sealed format',
      );
    expect(() => generateKeys(2)).toThrow('unknown sealed format 2');
  });
});

describe('the run record', () => {
  it('adds up cost, time and turns over every model step and holds no findings', () => {
    const record = runRecord({
      repo: 'digdir/genki',
      sha: 'abc',
      runId: '1',
      model: 'claude-opus-5-5',
      startedAt: '2026-11-16T03:17:00Z',
      outcomes: 'tenancy=success rights=success secrets=failure coordinate=skipped',
      executions: [
        [{ type: 'result', total_cost_usd: 2.5, duration_ms: 60_000, num_turns: 30 }],
        [{ type: 'result', total_cost_usd: 1.25, duration_ms: 30_000, num_turns: 10 }],
        [],
      ],
    });
    expect(record).toMatchObject({
      schema: 'digdir.security-sweep.run/v1',
      steps: 3,
      steps_completed: 2,
      cost_usd: 3.75,
      duration_s: 90,
      turns: 40,
    });
    expect(Object.keys(record)).not.toContain('findings');
  });

  it('says how each pass and the coordinator ended, so a reader needs no job log', () => {
    expect(
      stepOutcomes(
        'login=success tenancy=failure tenancy_retry=success rights=failure rights_retry=failure secrets=cancelled secrets_retry=skipped coordinate=skipped',
      ),
    ).toEqual({
      login: 'success',
      tenancy: 'failure',
      tenancy_retry: 'success',
      rights: 'failure',
      rights_retry: 'failure',
      secrets: 'cancelled',
      secrets_retry: 'skipped',
      merge: null,
      coordinate: 'skipped',
    });
  });

  it('records an unknown or missing outcome as null, never as the text it was given', () => {
    expect(stepOutcomes('tenancy=success rights=leaked-text')).toEqual({
      ...{
        login: null,
        tenancy: null,
        tenancy_retry: null,
        rights: null,
        rights_retry: null,
        secrets: null,
        secrets_retry: null,
        merge: null,
        coordinate: null,
      },
      tenancy: 'success',
    });
    expect(stepOutcomes('')).toEqual({
      login: null,
      tenancy: null,
      tenancy_retry: null,
      rights: null,
      rights_retry: null,
      secrets: null,
      secrets_retry: null,
      merge: null,
      coordinate: null,
    });
  });
});

const execution = (output: unknown, over: Record<string, unknown> = {}) => [
  { type: 'system', subtype: 'init' },
  { type: 'result', subtype: 'success', is_error: false, structured_output: output, ...over },
];

describe('reading what the model returned', () => {
  it('takes the structured output from the result message of the execution file', () => {
    expect(structuredOutput(execution({ candidates: [candidate()] }))).toEqual({
      candidates: [candidate()],
    });
  });

  it('takes nothing from a run that failed or never reached a result', () => {
    expect(structuredOutput(execution({ candidates: [] }, { is_error: true }))).toBeNull();
    expect(
      structuredOutput(execution({ candidates: [] }, { subtype: 'error_max_turns' })),
    ).toBeNull();
    expect(structuredOutput([{ type: 'system', subtype: 'init' }])).toBeNull();
    expect(structuredOutput(null)).toBeNull();
  });
});

describe('the sweep commands in the workflow', () => {
  const script = join(import.meta.dirname, 'security-sweep.ts');
  const secret = 'sk-leaked-token-in-evidence';
  const run = (command: string, cwd: string, env: Record<string, string>) =>
    spawnSync(process.execPath, [script, command], {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', RUNNER_TEMP: cwd, ...env },
    });

  it('merge reads the passes from their execution files and prints only the count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sweep-'));
    const found = candidate({ evidence: `apps/api/src/a.ts:40 logs ${secret}` });
    writeFileSync(
      join(dir, 'sweep-tenancy.json'),
      JSON.stringify(execution({ candidates: [found] })),
    );
    writeFileSync(
      join(dir, 'sweep-secrets.json'),
      JSON.stringify(execution({ candidates: [found] })),
    );
    const merge = run('merge', dir, {});
    expect(merge.status, merge.stderr).toBe(0);
    expect(merge.stdout).toBe('count=1\n');
    expect(merge.stderr).not.toContain(secret);
    expect(readFileSync(join(dir, '.sweep/candidates.json'), 'utf8')).toContain(secret);
  });

  it('seal reads the findings from the coordinator execution file and prints none of them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sweep-'));
    const coordinator = join(dir, 'claude-execution-output.json');
    writeFileSync(
      coordinator,
      JSON.stringify(
        execution({ findings: [finding({ evidence: `apps/api/src/a.ts:40 logs ${secret}` })] }),
      ),
    );
    const key = generateKeys();
    const sealed = run('seal', dir, {
      COORDINATE_EXECUTION: coordinator,
      SWEEP_PUBLIC_KEYS: key.publicKey,
      SHA: 'a'.repeat(40),
      OUTCOMES: 'tenancy=success rights=failure secrets=success coordinate=success',
    });
    expect(sealed.status, sealed.stderr).toBe(0);
    expect(`${sealed.stdout}${sealed.stderr}`).not.toContain(secret);
    const file = readFileSync(join(dir, 'security-sweep.sealed.json'), 'utf8');
    expect(file).not.toContain(secret);
    expect(open(JSON.parse(file), key.privateKey)).toContain(secret);
    expect(readFileSync(join(dir, 'security-sweep-run.json'), 'utf8')).not.toContain(secret);
  });

  it('seal seals the merged candidates when the coordinator failed, and prints none of them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sweep-'));
    writeFileSync(
      join(dir, 'sweep-tenancy.json'),
      JSON.stringify(
        execution({ candidates: [candidate({ evidence: `apps/api/src/a.ts:40 logs ${secret}` })] }),
      ),
    );
    expect(run('merge', dir, {}).stdout).toBe('count=1\n');
    const coordinator = join(dir, 'claude-execution-output.json');
    writeFileSync(coordinator, JSON.stringify(execution({}, { subtype: 'error_max_turns' })));
    const key = generateKeys();
    const sealed = run('seal', dir, {
      COORDINATE_EXECUTION: coordinator,
      SWEEP_PUBLIC_KEYS: key.publicKey,
      SHA: 'a'.repeat(40),
      OUTCOMES: 'tenancy=success rights=success secrets=success merge=success coordinate=failure',
    });
    expect(sealed.status, sealed.stderr).toBe(0);
    expect(`${sealed.stdout}${sealed.stderr}`).not.toContain(secret);
    const text = open(
      JSON.parse(readFileSync(join(dir, 'security-sweep.sealed.json'), 'utf8')),
      key.privateKey,
    );
    expect(text).toContain('**Unconfirmed:**');
    expect(text).toContain(secret);
  });

  it('seal writes the outcome of every model step into the run record', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sweep-'));
    const sealed = run('seal', dir, {
      SWEEP_PUBLIC_KEYS: generateKeys().publicKey,
      SHA: 'a'.repeat(40),
      OUTCOMES: 'tenancy=success rights=failure secrets=success coordinate=skipped',
    });
    expect(sealed.status, sealed.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'security-sweep-run.json'), 'utf8')).outcomes).toEqual(
      {
        login: null,
        tenancy: 'success',
        tenancy_retry: null,
        rights: 'failure',
        rights_retry: null,
        secrets: 'success',
        secrets_retry: null,
        merge: null,
        coordinate: 'skipped',
      },
    );
  });

  it('merge takes a retried pass from its retry, and seal counts the cost of both attempts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sweep-'));
    writeFileSync(
      join(dir, 'sweep-tenancy.json'),
      JSON.stringify(
        execution({ candidates: [] }, { subtype: 'error_max_turns', total_cost_usd: 6 }),
      ),
    );
    writeFileSync(
      join(dir, 'sweep-tenancy-retry.json'),
      JSON.stringify(execution({ candidates: [candidate()] }, { total_cost_usd: 2 })),
    );
    expect(run('merge', dir, {}).stdout).toBe('count=1\n');
    const sealed = run('seal', dir, {
      SWEEP_PUBLIC_KEYS: generateKeys().publicKey,
      SHA: 'a'.repeat(40),
    });
    expect(sealed.status, sealed.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'security-sweep-run.json'), 'utf8')).cost_usd).toBe(8);
  });

  it('verdict writes only outcomes to the job summary and exits non-zero when the sweep is incomplete', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sweep-'));
    const summary = join(dir, 'summary.md');
    const outcomes =
      'keys=success probe=success login=success tenancy=failure tenancy_retry=failure rights=success secrets=success coordinate=success merge=success seal=success store=success';
    const result = run('verdict', dir, { GITHUB_STEP_SUMMARY: summary, OUTCOMES: outcomes });
    expect(result.status).toBe(1);
    expect(readFileSync(summary, 'utf8')).toBe(`${verdict(outcomes).summary}\n`);
  });
});

describe('the verdict at the end of the job', () => {
  const complete =
    'keys=success probe=success login=success tenancy=success rights=success secrets=success coordinate=success merge=success seal=success store=success';

  it('a complete run ends the job in success and says the findings are sealed', () => {
    expect(verdict(complete)).toEqual({
      ok: true,
      summary:
        '4 of 4 steps finished; findings sealed for the maintainers. See the security sweep section in docs/review.md to open them.',
    });
    expect(verdict(complete.replace('coordinate=success', 'coordinate=skipped')).ok).toBe(true);
  });

  it('a run with a failed pass ends the job in failure', () => {
    const result = verdict(`${complete} tenancy=failure tenancy_retry=failure`);
    expect(result.ok).toBe(false);
    expect(result.summary).toMatch(/^3 of 4 steps finished, tenancy failure; findings sealed/);
  });

  it('a pass that succeeded on its retry counts as finished', () => {
    expect(verdict(`${complete} rights=failure rights_retry=success`).ok).toBe(true);
  });

  it('a run whose coordinator failed ends the job in failure', () => {
    expect(verdict(complete.replace('coordinate=success', 'coordinate=failure')).ok).toBe(false);
  });

  it('a run whose merge failed ends the job in failure, though the coordinator was skipped', () => {
    const result = verdict(
      complete
        .replace('coordinate=success', 'coordinate=skipped')
        .replace('merge=success', 'merge=failure'),
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toMatch(
      /^3 of 4 steps finished, coordinate skipped, merge failure; findings sealed/,
    );
  });

  it('a run whose Azure login failed ends the job in failure', () => {
    const result = verdict(
      'keys=success probe=success login=failure tenancy=skipped rights=skipped secrets=skipped coordinate=skipped merge=success seal=success store=success',
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toMatch(/^Azure login failure; 1 of 4 steps finished, tenancy skipped/);
  });

  it('a run whose sealed findings could not be stored ends the job in failure and says so', () => {
    const result = verdict(complete.replace('store=success', 'store=failure'));
    expect(result.ok).toBe(false);
    expect(result.summary).toBe(
      '4 of 4 steps finished; findings sealed but not stored (store failure), and not kept anywhere.',
    );
    expect(verdict(complete.replace(' store=success', '')).summary).toMatch(
      /sealed but not stored \(store did not run\), and not kept anywhere\.$/,
    );
  });

  it('sealed findings that could not be stored are kept as a sealed artifact, so nothing is lost', () => {
    const result = verdict(
      complete.replace('store=success', 'store=failure') + ' fallback=success',
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toBe(
      '4 of 4 steps finished; findings sealed but not stored (store failure), kept as a sealed artifact of this run instead.',
    );
  });

  it('a run whose store check failed before the models ends the job in failure and says so', () => {
    const result = verdict(
      'keys=success probe=failure login=skipped tenancy=skipped rights=skipped secrets=skipped coordinate=skipped merge=success seal=success',
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toMatch(/^store check failure; Azure login skipped; 1 of 4 steps/);
  });

  it('a run without a key to seal to ends the job in failure and says nothing was sealed', () => {
    const result = verdict('keys=failure');
    expect(result.ok).toBe(false);
    expect(result.summary).toBe(
      'key check failure; Azure login did not run; 0 of 4 steps finished, tenancy did not run, rights did not run, secrets did not run, coordinate did not run, merge did not run; nothing was sealed.',
    );
  });
});

describe('a maintainer key', () => {
  const script = join(import.meta.dirname, 'security-sweep.ts');
  const node = (args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

  it.skipIf(process.platform === 'win32')(
    'keygen writes the private key 0600 and refuses to overwrite one',
    () => {
      const keyPath = join(mkdtempSync(join(tmpdir(), 'key-')), 'genki', 'sweep.pem');
      const made = node(['keygen', keyPath]);
      expect(made.status, made.stderr).toBe(0);
      expect(made.stdout).not.toContain('PRIVATE KEY');
      const fd = openSync(keyPath, 'r');
      try {
        const { mode, size } = fstatSync(fd);
        expect(mode & 0o777).toBe(0o600);
        const contents = () => {
          const buffer = Buffer.alloc(size);
          readSync(fd, buffer, 0, size, 0);
          return buffer.toString('utf8');
        };
        const privateKey = contents();
        const sealed = seal('secret report', publicKeys(made.stdout));
        expect(open(sealed, privateKey)).toBe('secret report');
        const again = node(['keygen', keyPath]);
        expect(again.status).not.toBe(0);
        expect(again.stderr).toContain('EEXIST');
        expect(fstatSync(fd).size).toBe(size);
        expect(contents()).toBe(privateKey);
      } finally {
        closeSync(fd);
      }
    },
  );

  it('keys refuses to start the sweep without a hybrid key, a private store and the identity that writes to it', () => {
    const keys = (env: Record<string, string>) =>
      spawnSync(process.execPath, [script, 'keys'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', ...env },
      });
    const ready = {
      SWEEP_PUBLIC_KEYS: generateKeys().publicKey,
      SWEEP_STORAGE_ACCOUNT: 'genaitestdata1',
      SWEEP_WRITER_CLIENT_ID: randomUUID(),
      SWEEP_TENANT_ID: randomUUID(),
    };
    expect(keys(ready).status, keys(ready).stderr).toBe(0);
    const without = (name: keyof typeof ready) =>
      keys(Object.fromEntries(Object.entries(ready).filter(([k]) => k !== name)));
    expect(without('SWEEP_STORAGE_ACCOUNT').stderr).toContain('SECURITY_SWEEP_STORAGE_ACCOUNT');
    for (const name of ['SWEEP_WRITER_CLIENT_ID', 'SWEEP_TENANT_ID'] as const) {
      const refused = without(name);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain('SECURITY_SWEEP_WRITER_CLIENT_ID');
      expect(refused.stderr).toContain('SECURITY_SWEEP_TENANT_ID');
    }
    expect(keys({ ...ready, SWEEP_PUBLIC_KEYS: rsa().publicKey }).stderr).toContain('keygen');
  });
});
