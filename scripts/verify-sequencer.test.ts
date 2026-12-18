import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BaseSequencer } from 'vitest/node';
import { repoRoot } from './setup.ts';
import { firstOf, firstVariable, ownTests } from './verify-first.ts';
import ChangedFirst from './verify-sequencer.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Eight files that each log their name when they start and take a while, run on one worker.
const startOrder = (first: string | undefined) => {
  const dir = mkdtempSync(join(tmpdir(), 'genki-sequencer-'));
  dirs.push(dir);
  const log = join(dir, 'order.txt');
  writeFileSync(
    join(dir, 'vitest.config.mjs'),
    `import ChangedFirst from ${JSON.stringify(join(repoRoot, 'scripts/verify-sequencer.ts'))};\nexport default { test: { include: ['*.test.mjs'], fileParallelism: false, sequence: { sequencer: ChangedFirst } } };\n`,
  );
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
    writeFileSync(
      join(dir, `${name}.test.mjs`),
      `import { appendFileSync } from 'node:fs';\nimport { it } from 'vitest';\nappendFileSync(${JSON.stringify(log)}, '${name}\\n');\nit('${name}', () => {});\n`,
    );
  const env = { ...process.env };
  Reflect.deleteProperty(env, firstVariable);
  if (first) env[firstVariable] = first;
  const run = spawnSync(
    process.execPath,
    [join(repoRoot, 'node_modules/vitest/vitest.mjs'), 'run', '--root', dir],
    { cwd: dir, encoding: 'utf8', env },
  );
  expect(run.status, run.stderr).toBe(0);
  return readFileSync(log, 'utf8').trim().split('\n');
};

describe('the change runs its own tests first', () => {
  it('counts the test files the change touches and those beside a source file it changes', () => {
    expect(
      ownTests([
        'apps/portal/src/screens/datasets/LicenceCard.tsx',
        'packages/kernel/src/gate.test.ts',
        'packages/kernel/src/gate.ts',
        'docs/x.md',
      ]),
    ).toEqual([
      'apps/portal/src/screens/datasets/LicenceCard.test.ts',
      'apps/portal/src/screens/datasets/LicenceCard.test.tsx',
      'packages/kernel/src/gate.test.ts',
      'packages/kernel/src/gate.test.tsx',
    ]);
  });

  it('moves the named files ahead and keeps the order of both groups otherwise', () => {
    const order = ['slow.test.ts', 'b.test.ts', 'own.test.ts', 'c.test.ts', 'mine.test.ts'];
    expect(firstOf(order, (path) => path, new Set(['mine.test.ts', 'own.test.ts']))).toEqual([
      'own.test.ts',
      'mine.test.ts',
      'slow.test.ts',
      'b.test.ts',
      'c.test.ts',
    ]);
    expect(firstOf(order, (path) => path, new Set())).toEqual(order);
  });

  // vitest starts the next file before the one ahead ends, so the named file is among the first few.
  it('starts the file named in GENKI_VERIFY_FIRST among the first in a real vitest run', () => {
    for (const name of ['h', 'e'])
      expect(startOrder(`${name}.test.mjs`).indexOf(name)).toBeLessThan(3);
  }, 60_000);

  // vitest sorts failed files first, then the longest, by its cache of earlier runs.
  const ctx = {
    config: { root: '/repo' },
    cache: {
      getTestSpecificationResult: (spec: { moduleId: string }) => ({
        failed: spec.moduleId.endsWith('failed.test.ts'),
        duration: spec.moduleId.length,
      }),
    },
  };
  const spec = (name: string) => ({
    moduleId: `/repo/${name}`,
    project: { name: 'genki', config: { sequence: { groupOrder: 0 }, isolate: true } },
  });
  const sorted = async (first: string | undefined, Sequencer = ChangedFirst) => {
    const before = process.env[firstVariable];
    if (first === undefined) Reflect.deleteProperty(process.env, firstVariable);
    else process.env[firstVariable] = first;
    try {
      const files = ['a.test.ts', 'failed.test.ts', 'longer-name.test.ts', 'own.test.ts'].map(spec);
      const order = await new Sequencer(ctx as never).sort(files as never);
      return order.map((file) => file.moduleId.slice('/repo/'.length));
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, firstVariable);
      else process.env[firstVariable] = before;
    }
  };

  it('keeps the order vitest gives when the variable is unset or empty, as in CI', async () => {
    const vitestOrder = await sorted(undefined, BaseSequencer);
    expect(vitestOrder).toEqual([
      'failed.test.ts',
      'longer-name.test.ts',
      'own.test.ts',
      'a.test.ts',
    ]);
    expect(await sorted(undefined)).toEqual(vitestOrder);
    expect(await sorted('')).toEqual(vitestOrder);
  });

  it('puts the named files first and keeps vitest order behind them', async () => {
    expect(await sorted('own.test.ts')).toEqual([
      'own.test.ts',
      'failed.test.ts',
      'longer-name.test.ts',
      'a.test.ts',
    ]);
  });

  it('is the sequencer vitest.config.ts gives vitest', async () => {
    const config = (await import('../vitest.config.ts')).default as {
      test?: { sequence?: { sequencer?: unknown } };
    };
    expect(config.test?.sequence?.sequencer).toBe(ChangedFirst);
  });
});
