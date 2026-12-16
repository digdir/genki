import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkImports, findCycles, importsOf } from './import-graph.ts';

const roots: string[] = [];

const repo = (files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), 'import-graph-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('the import graph check', () => {
  it('reports a cycle of runtime imports', () => {
    const root = repo({
      'packages/a/src/x.ts': "import { y } from './y.js';\nexport const x = y;",
      'packages/a/src/y.ts': "import { x } from './x.js';\nexport const y = () => x;",
    });
    expect(checkImports(root)).toEqual({
      cycles: [['packages/a/src/x.ts', 'packages/a/src/y.ts']],
      unresolved: [],
    });
  });

  it('ignores a cycle closed only by a type import', () => {
    const root = repo({
      'packages/a/src/x.ts': "import { y } from './y.js';\nexport type X = string;",
      'packages/a/src/y.ts': "import type { X } from './x.js';\nexport const y: X = '';",
    });
    expect(checkImports(root).cycles).toEqual([]);
  });

  it('reports a runtime cycle even when a type import closes a shorter one', () => {
    const root = repo({
      'packages/a/src/x.ts': "import './y.js';",
      'packages/a/src/y.ts': "import type { X } from './x.js';\nimport './z.js';",
      'packages/a/src/z.ts': "export * from './x.js';",
    });
    expect(checkImports(root).cycles).toEqual([
      ['packages/a/src/x.ts', 'packages/a/src/y.ts', 'packages/a/src/z.ts'],
    ]);
  });

  it('counts an import of inline type specifiers as a runtime import', () => {
    expect(importsOf('a.ts', "import { type A } from './a.js';")).toEqual([
      { specifier: './a.js', typeOnly: false },
    ]);
  });

  it('reads dynamic imports, require and type references', () => {
    expect(
      importsOf(
        'a.ts',
        [
          '/// <reference types="node" />',
          "const b = await import('./b.js');",
          "const c = require('./c.cjs');",
          "type D = typeof import('./d.js');",
          "export type { E } from './e.js';",
        ].join('\n'),
      ),
    ).toEqual([
      { specifier: './b.js', typeOnly: false },
      { specifier: './c.cjs', typeOnly: false },
      { specifier: './d.js', typeOnly: true },
      { specifier: './e.js', typeOnly: true },
      { specifier: 'node', typeOnly: true },
    ]);
  });

  it('follows workspace packages through node_modules and their source export', () => {
    const root = repo({
      'packages/a/package.json': JSON.stringify({ exports: { '.': { source: './src/a.ts' } } }),
      'packages/a/src/a.ts': "import '@t/b/sub';",
      'packages/b/package.json': JSON.stringify({ exports: { './*': { source: './src/*.ts' } } }),
      'packages/b/src/sub.ts': "import '@t/a';",
    });
    mkdirSync(join(root, 'node_modules/@t'), { recursive: true });
    symlinkSync(join(root, 'packages/a'), join(root, 'node_modules/@t/a'));
    symlinkSync(join(root, 'packages/b'), join(root, 'node_modules/@t/b'));
    expect(checkImports(root).cycles).toEqual([['packages/a/src/a.ts', 'packages/b/src/sub.ts']]);
  });

  it('puts the matched part of a wildcard export into every * of its target', () => {
    const root = repo({
      'packages/a/package.json': JSON.stringify({ exports: { '.': { source: './src/a.ts' } } }),
      'packages/a/src/a.ts': "import '@t/b/sub';",
      'packages/b/package.json': JSON.stringify({ exports: { './*': { source: './src/*/*.ts' } } }),
      'packages/b/src/sub/sub.ts': "import '@t/a';",
    });
    mkdirSync(join(root, 'node_modules/@t'), { recursive: true });
    symlinkSync(join(root, 'packages/a'), join(root, 'node_modules/@t/a'));
    symlinkSync(join(root, 'packages/b'), join(root, 'node_modules/@t/b'));
    expect(checkImports(root)).toEqual({
      cycles: [['packages/a/src/a.ts', 'packages/b/src/sub/sub.ts']],
      unresolved: [],
    });
  });

  it('reports an import that does not resolve, unless a bundler resolves it with ?inline', () => {
    const root = repo({
      'apps/web/src/a.ts': [
        "import './missing.js';",
        "import 'not-installed';",
        "import 'installed/lib/util';",
        "import 'installed';",
        "import css from './a.css?inline';",
        "import other from '@t/elsewhere/styles.css?inline';",
      ].join('\n'),
      'apps/web/src/a.css': '',
      'node_modules/installed/package.json': JSON.stringify({ main: 'lib/index.js' }),
      'node_modules/installed/lib/index.js': '',
      'node_modules/installed/lib/util.js': '',
    });
    expect(checkImports(root)).toEqual({
      cycles: [],
      unresolved: ['apps/web/src/a.ts -> ./missing.js', 'apps/web/src/a.ts -> not-installed'],
    });
  });

  it('leaves out the dist folder of a package', () => {
    const root = repo({
      'packages/a/dist/x.js': "import './y.js';",
      'packages/a/dist/y.js': "import './x.js';",
    });
    expect(checkImports(root).cycles).toEqual([]);
  });

  it('finds a module that imports itself', () => {
    expect(findCycles(new Map([['a', ['a']]]))).toEqual([['a']]);
  });
});
