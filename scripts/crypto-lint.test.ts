import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  algorithmLiterals,
  checkAllowlist,
  lintRepository,
  policyPackage,
  repoRoot,
  scanned,
  unallowed,
  type AllowEntry,
} from './crypto-lint.ts';

const literals = (source: string) => algorithmLiterals('apps/api/src/x.ts', source);

describe('the crypto lint', () => {
  it('flags an algorithm named in a crypto call, an option or a constant', () => {
    const source = [
      "createHash('sha256');",
      "crypto.subtle.digest('SHA-256', bytes);",
      "createCipheriv('aes-256-gcm', key, iv);",
      "jwtVerify(token, keys, { algorithms: ['RS256'] });",
      "const header = { alg: key.alg ?? 'ES256' };",
      "const algo = 'sha512';",
      'hkdfSync(`sha384`, a, b, c, 32);',
    ].join('\n');
    expect(literals(source).map((f) => [f.line, f.literal])).toEqual([
      [1, 'sha256'],
      [2, 'SHA-256'],
      [3, 'aes-256-gcm'],
      [4, 'RS256'],
      [5, 'ES256'],
      [6, 'sha512'],
      [7, 'sha384'],
    ]);
  });

  it('flags an algorithm passed to a crypto function imported under another name', () => {
    const source = [
      "import { createHash as digestOf, createHmac } from 'node:crypto';",
      "digestOf('sha1');",
      "createHmac('md5', key);",
    ].join('\n');
    expect(literals(source).map((f) => [f.line, f.literal])).toEqual([
      [2, 'sha1'],
      [3, 'md5'],
    ]);
  });

  it('flags an algorithm in code carried as a string, such as a worker source', () => {
    const source = [
      'const workerSource = `',
      "const crypto = require('node:crypto');",
      "crypto.createHmac('sha256', key);",
      '`;',
    ].join('\n');
    expect(literals(source).map((f) => [f.line, f.literal])).toEqual([[3, 'sha256']]);
  });

  it('ignores an algorithm name used as a field name, a type or a route parameter', () => {
    const source = [
      "type Edition = Omit<Framed, 'sha256'>;",
      "const hash = c.req.param('sha256');",
      "const id = textOf(meta, 'sha256');",
      'const file = { sha256: hex };',
      "createHash(hashes.content).digest('hex');",
    ].join('\n');
    expect(literals(source)).toEqual([]);
  });

  it('lets an allowlisted literal through only up to its count', () => {
    const findings = literals("createHash('sha1'); createHash('sha1');");
    const entry: AllowEntry = {
      file: 'apps/api/src/x.ts',
      literal: 'sha1',
      count: 1,
      reason: 'protocol',
    };
    expect(unallowed(findings, [entry])).toHaveLength(1);
    expect(unallowed(findings, [{ ...entry, count: 2 }])).toEqual([]);
    expect(unallowed(findings, [{ ...entry, literal: 'md5' }])).toHaveLength(2);
    expect(unallowed(findings, [{ under: 'apps/api/', literal: 'sha1', reason: 'r' }])).toEqual([]);
  });

  it('refuses an allowlist entry without a reason, or a file entry without a literal and count', () => {
    expect(
      checkAllowlist([
        { file: 'a.ts', literal: 'sha1', count: 1, reason: ' ' },
        { file: 'b.ts', reason: 'why' },
        { under: 'c/', file: 'c/d.ts', literal: 'md5', count: 1, reason: 'why' },
      ]),
    ).toEqual([
      'entry 0 has no reason',
      'entry 1 for b.ts needs a literal and a count',
      'entry 2 needs exactly one of file and under',
    ]);
  });

  it('scans app and package sources, but not tests or the policy package itself', () => {
    expect(scanned('apps/api/src/bff/bff.ts')).toBe(true);
    expect(scanned('packages/identity/src/verify.tsx')).toBe(true);
    expect(scanned('apps/api/src/bff/bff.test.ts')).toBe(false);
    expect(scanned('packages/operations/src/wasm.test-utils.ts')).toBe(false);
    expect(scanned('packages/crypto-policy/src/index.ts')).toBe(false);
    expect(scanned('scripts/crypto-lint.ts')).toBe(false);
  });

  it('finds no algorithm outside the crypto policy and the allowlist in this repository', () => {
    const { problems, left } = lintRepository();
    expect(problems).toEqual([]);
    expect(left).toEqual([]);
  });

  it('agrees with the CBOM: every use site it lists in apps and packages is the policy or allowlisted', () => {
    const baseline = readFileSync(join(repoRoot, 'docs/security/cbom-baseline.json'), 'utf8');
    const allowlist = JSON.parse(
      readFileSync(join(repoRoot, 'scripts/crypto-lint.json'), 'utf8'),
    ) as AllowEntry[];
    const files = [...baseline.matchAll(/"location": "([^"]+)"/g)].map(([, file]) => file);
    const outside = files.filter(
      (file) =>
        /^(apps|packages)\//.test(file) &&
        !file.startsWith(policyPackage) &&
        !allowlist.some(
          (entry) => entry.file === file || (entry.under && file.startsWith(entry.under)),
        ),
    );
    expect(files.some((file) => file.startsWith(policyPackage))).toBe(true);
    expect(outside).toEqual([]);
  });
});
