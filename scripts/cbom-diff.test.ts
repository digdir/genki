import { describe, expect, it } from 'vitest';
import {
  cipherAlgorithm,
  hashAlgorithm,
  joseAlgorithm,
  buildCbom,
  type Algorithm,
  type Finding,
} from './cbom.ts';
import { gate } from './cbom-diff.ts';

const use = (algorithm: Algorithm, location: string, line = 1, symbol = 'call'): Finding => ({
  algorithm,
  location,
  line,
  symbol,
  library: 'node:crypto',
  purpose: 'test',
});

const baseline = buildCbom([
  use(hashAlgorithm('sha256'), 'apps/api/src/a.ts'),
  use(cipherAlgorithm('aes-256-gcm'), 'apps/api/src/a.ts'),
  use(joseAlgorithm('RS256'), 'packages/identity/src/verify.ts', 10, 'jwtVerify'),
]);

const withExtra = (...extra: Finding[]) =>
  buildCbom([
    use(hashAlgorithm('sha256'), 'apps/api/src/a.ts'),
    use(cipherAlgorithm('aes-256-gcm'), 'apps/api/src/a.ts'),
    use(joseAlgorithm('RS256'), 'packages/identity/src/verify.ts', 10, 'jwtVerify'),
    ...extra,
  ]);

describe('the CBOM gate', () => {
  it('fails a new algorithm that is not in the baseline and says how to accept it', async () => {
    const result = await gate(
      baseline,
      withExtra(use(joseAlgorithm('ES256'), 'apps/api/src/b.ts')),
    );
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toContain('new algorithm: ES256');
    expect(result.lines.join('\n')).toContain('node scripts/cbom.ts --accept');
  });

  it('fails a new parameter set of an algorithm already in the baseline', async () => {
    const result = await gate(
      baseline,
      withExtra(use(cipherAlgorithm('aes-128-gcm'), 'apps/api/src/a.ts')),
    );
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toContain(
      'new parameter set of AES: AES-128-GCM (parameter set 128)',
    );
  });

  it('fails a new use site of a public-key algorithm', async () => {
    const result = await gate(
      baseline,
      withExtra(
        use(joseAlgorithm('RS256'), 'apps/api/src/new.ts', 3, 'SignJWT.setProtectedHeader'),
      ),
    );
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toContain(
      'new use of RS256: apps/api/src/new.ts SignJWT.setProtectedHeader',
    );
  });

  it('passes a public-key use site that only moved to another line', async () => {
    const moved = buildCbom([
      use(hashAlgorithm('sha256'), 'apps/api/src/a.ts'),
      use(cipherAlgorithm('aes-256-gcm'), 'apps/api/src/a.ts'),
      use(joseAlgorithm('RS256'), 'packages/identity/src/verify.ts', 99, 'jwtVerify'),
    ]);
    expect((await gate(baseline, moved)).ok).toBe(true);
  });

  it('passes a new use site of a symmetric algorithm already in the baseline', async () => {
    expect(
      (await gate(baseline, withExtra(use(hashAlgorithm('sha256'), 'apps/worker/src/x.ts')))).ok,
    ).toBe(true);
  });

  it('passes a removed algorithm and prints it', async () => {
    const result = await gate(
      baseline,
      buildCbom([
        use(hashAlgorithm('sha256'), 'apps/api/src/a.ts'),
        use(cipherAlgorithm('aes-256-gcm'), 'apps/api/src/a.ts'),
      ]),
    );
    expect(result.ok).toBe(true);
    expect(result.lines.join('\n')).toContain('removed: RS256');
  });

  it('fails when the table is not the one the baseline gives', async () => {
    const result = await gate(baseline, baseline, '# edited by hand\n');
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toContain(
      'docs/security/cbom.md is not what the baseline gives.',
    );
  });
});
