import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, expect } from 'vitest';
import { loadedDirVariable } from './verify-loaded.ts';

const dir = process.env[loadedDirVariable];

interface Worker {
  evaluatedModules?: { fileToModulesMap?: Map<string, unknown> };
}

if (dir) {
  let test: string | undefined;
  beforeEach(() => {
    test = expect.getState().testPath ?? test;
  });
  // vitest's public import list misses lazy imports; the worker's module map has every file it ran.
  afterAll(() => {
    const worker = (globalThis as { __vitest_worker__?: Worker }).__vitest_worker__;
    const loads = [...(worker?.evaluatedModules?.fileToModulesMap?.keys() ?? [])];
    if (!test || !loads.length) return;
    const name = createHash('sha1').update(test).digest('hex');
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ test, loads }));
  });
}
