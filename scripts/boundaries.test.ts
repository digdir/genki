import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { boundaryDepth, boundaryRules } from '../eslint.config.js';

const root = join(import.meta.dirname, '..');
const eslint = new ESLint({ cwd: root });

const broken = async (filePath: string, code: string) => {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  return [
    ...new Set(
      (result?.messages ?? [])
        .map((message) => message.ruleId ?? '')
        .filter((rule) => rule.startsWith('boundaries/'))
        .map((rule) => rule.slice('boundaries/'.length)),
    ),
  ];
};

const cases: Record<string, [file: string, code: string, broken: boolean][]> = {
  'contracts-are-leaf': [
    ['packages/contracts/src/a.ts', "import { createHash } from 'node:crypto';", true],
    ['packages/contracts/src/a.ts', "export { z } from 'zod';", true],
    ['packages/contracts/src/a.ts', "import type { Kernel } from '@genai/kernel';", true],
    ['packages/contracts/src/deep/a.ts', "import '../../../kernel/src/index.js';", true],
    ['packages/contracts/src/deep/a.ts', "import '../flags.js';", false],
    ['packages/contracts/src/a.test.ts', "import { z } from 'zod';", false],
  ],
  'kernel-knows-only-contracts': [
    ['packages/kernel/src/a.ts', "import '@genai/port-model';", true],
    ['packages/kernel/src/a.ts', "import { readFile } from 'node:fs/promises';", true],
    ['packages/kernel/src/a.ts', "import '../../port-model/src/index.js';", true],
    ['packages/kernel/src/a.ts', "import { flags } from '@genai/contracts/flags';", false],
    ['packages/kernel/src/a.ts', "import '../../contracts/src/index.js';", false],
    ['packages/kernel/src/a.test.ts', "import '@genai/port-model';", false],
  ],
  'no-code-execution-in-the-platform': [
    ['packages/retrieval/src/a.ts', "import { spawn } from 'node:child_process';", true],
    ['packages/retrieval/src/a.ts', "const vm = await import('vm');", true],
    ['apps/api/src/testkit.ts', "const threads = require('node:worker_threads');", true],
    ['packages/operations/src/module.ts', "import { Worker } from 'node:worker_threads';", false],
    ['packages/retrieval/src/a.test.ts', "import { spawn } from 'node:child_process';", false],
  ],
  'designsystemet-cli-only-in-tests': [
    [
      'packages/ui-blocks/src/a.tsx',
      "import { formatThemeCSS } from '@digdir/designsystemet';",
      true,
    ],
    ['apps/api/src/testkit.ts', "import '@digdir/designsystemet/package.json';", true],
    [
      'packages/ui-blocks/src/a.tsx',
      "import { Button } from '@digdir/designsystemet-react';",
      false,
    ],
    ['packages/ui-blocks/src/a.test.tsx', "import '@digdir/designsystemet';", false],
  ],
  'vendor-sdks-only-in-providers': [
    ['packages/retrieval/src/a.ts', "import pg from 'pg';", true],
    ['packages/retrieval/src/a.test.ts', "import PgBoss from 'pg-boss';", true],
    ['apps/portal/src/a.ts', "import type { TokenCredential } from '@azure/identity';", true],
    ['packages/retrieval/src/a.ts', "import { compressors } from 'hyparquet-compressors';", false],
    ['packages/providers-postgres/src/a.ts', "import pg from 'pg';", false],
  ],
  // Only the one named browser file may import pdf.js outside the provider packages (ADR 0095).
  'pdfjs-only-where-a-pdf-is-read-or-drawn': [
    ['packages/retrieval/src/a.ts', "type Doc = typeof import('pdfjs-dist/legacy');", true],
    ['packages/ui-blocks/src/document-view/CitedPages.tsx', "import('pdfjs-dist');", true],
    ['packages/ui-assembly/src/pdfjs.ts', "import('pdfjs-dist');", true],
    ['packages/ui-assembly/src/pdfjs.ts', 'import(`pdfjs-dist/${build}`);', true],
    ['packages/ui-blocks/src/document-view/pdfjs.ts', "import('pdfjs-dist');", false],
    ['packages/providers-documents/src/a.ts', "import('pdfjs-dist');", false],
  ],
  'vendor-providers-only-in-composition': [
    ['packages/retrieval/src/a.ts', "import { openAi } from '@genai/providers-openai';", true],
    ['packages/retrieval/src/a.ts', "export * from '@genai/providers-anthropic/models';", true],
    ['packages/retrieval/src/a.ts', "import '../../providers-pgvector/src/index.js';", true],
    ['apps/portal/src/a.ts', "import '../../../packages/providers-pgboss/src/index.js';", true],
    ['packages/retrieval/src/a.ts', "import '@genai/providers-postgres';", false],
    ['packages/composition/src/a.ts', "import '@genai/providers-openai';", false],
    ['apps/parity/src/a.ts', "import '@genai/providers-openai';", false],
    ['packages/retrieval/src/a.test.ts', "import '@genai/providers-openai';", false],
  ],
  'only-apps-compose': [
    ['packages/retrieval/src/a.ts', "import { createApp } from '@genai/api';", true],
    ['packages/retrieval/src/a.test.ts', "import '../../../apps/api/src/testkit.js';", true],
    ['apps/admin-mcp/src/a.test.ts', "import '../../api/src/testkit.js';", false],
  ],
};

describe('the import boundaries in eslint.config.js', () => {
  it('has a violating case for every boundary rule', () => {
    for (const rule of boundaryRules)
      expect(
        cases[rule.name]?.some(([, , fails]) => fails),
        rule.name,
      ).toBe(true);
  });

  for (const [rule, ruleCases] of Object.entries(cases))
    it(`${rule}: refuses the imports it forbids and lets the rest through`, async () => {
      for (const [file, code, fails] of ruleCases)
        expect(await broken(file, code), `${file}: ${code}`).toEqual(fails ? [rule] : []);
    });

  it('reaches every source file in packages and apps, however deep', () => {
    const deepest = (dir: string, depth: number): number =>
      readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !['node_modules', 'dist'].includes(entry.name))
        .reduce((max, entry) => Math.max(max, deepest(join(dir, entry.name), depth + 1)), depth);
    expect(deepest(join(root, 'packages'), 1)).toBeLessThanOrEqual(boundaryDepth);
    expect(deepest(join(root, 'apps'), 1)).toBeLessThanOrEqual(boundaryDepth);
  });
});
