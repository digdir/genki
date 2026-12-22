import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import js from '@eslint/js';
import { builtinRules } from 'eslint/use-at-your-own-risk';
import tseslint from 'typescript-eslint';

export const boundaryDepth = 16;
const sources = '*.{ts,tsx,mts,cts,js,mjs,cjs}';
const up = (count) => `^(\\.\\/)?(\\.\\.\\/){${count}}`;
const appNames = readdirSync(join(import.meta.dirname, 'apps'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const vendorProviders = 'providers-(openai|anthropic|langfuse|pgvector|pgboss|azure-blob)(\\/|$)';

const importsMatching = (pattern) =>
  [
    `ImportDeclaration[source.value=/${pattern}/]`,
    `ExportNamedDeclaration[source.value=/${pattern}/]`,
    `ExportAllDeclaration[source.value=/${pattern}/]`,
    `ImportExpression[source.value=/${pattern}/]`,
    `ImportExpression[source.quasis.0.value.raw=/${pattern}/]`,
    `TSImportType[source.value=/${pattern}/]`,
    `TSExternalModuleReference[expression.value=/${pattern}/]`,
    `CallExpression[callee.name='require'][arguments.0.value=/${pattern}/]`,
  ].join(', ');

export const boundaryRules = [
  {
    name: 'contracts-are-leaf',
    message: 'contracts depend on nothing but the standard library',
    scope: ['packages/contracts'],
    ignores: ['**/*.test.ts'],
    patterns: (depth) => ['^(?!\\.)', `${up(depth - 1)}(?!contracts\\/)`],
  },
  {
    name: 'kernel-knows-only-contracts',
    message: 'the kernel imports only @genai/contracts',
    scope: ['packages/kernel'],
    ignores: ['**/*.test.ts'],
    patterns: (depth) => [
      '^(?!\\.|@genai\\/contracts(\\/|$))',
      `${up(depth - 1)}(?!(kernel|contracts)\\/)`,
    ],
  },
  {
    name: 'no-code-execution-in-the-platform',
    message:
      'ADR 0043: code a model, user or tenant writes runs in agentctl, never in the platform; the one exception is the sandboxed WebAssembly module of ADR 0049',
    scope: ['apps/api', 'apps/worker', 'packages/*'],
    ignores: ['**/*.test.ts', '**/*.test-utils.ts', 'packages/operations/src/module.ts'],
    patterns: () => ['^(node:)?(child_process|vm|worker_threads)$'],
  },
  {
    name: 'designsystemet-cli-only-in-tests',
    message:
      'the theme CSS is built from our own template; the Designsystemet CLI package is a dev dependency for the differential tests',
    scope: ['packages/*', 'apps/*'],
    ignores: ['**/*.test.ts', '**/*.test.tsx'],
    patterns: () => ['^@digdir\\/designsystemet(\\/|$)'],
  },
  {
    name: 'vendor-sdks-only-in-providers',
    message:
      'model, search, database and document library clients may only be imported by provider packages',
    scope: ['packages/*', 'apps/*'],
    ignores: ['packages/providers-*/**'],
    patterns: () => [
      '^(openai|@anthropic-ai|pg|pg-boss|postgres|drizzle-orm|@azure|mammoth|hyparquet)(\\/|$)',
    ],
  },
  {
    name: 'pdfjs-only-where-a-pdf-is-read-or-drawn',
    message:
      'ADR 0095: pdf.js is imported by provider packages, and in the browser by the one file that draws a cited page',
    scope: ['packages/*', 'apps/*'],
    ignores: ['packages/providers-*/**', 'packages/ui-blocks/src/document-view/pdfjs.ts'],
    patterns: () => ['^pdfjs-dist(\\/|$)'],
  },
  {
    name: 'vendor-providers-only-in-composition',
    message: 'ADR 0023: vendor-named providers are wired in by composition roots',
    scope: ['packages/*', 'apps/*'],
    ignores: [
      'packages/providers-*/**',
      'packages/composition/**',
      'apps/api/src/composition.ts',
      'apps/api/src/main.ts',
      'apps/api/src/composition/**',
      'apps/worker/src/main.ts',
      'apps/parity/**',
      'packages/*/src/scripts/**',
      '**/*.test.ts',
      '**/*.test.tsx',
    ],
    patterns: (depth, scope) => [
      `^@genai\\/${vendorProviders}`,
      `${up(depth)}packages\\/${vendorProviders}`,
      ...(scope === 'packages/*' ? [`${up(depth - 1)}${vendorProviders}`] : []),
    ],
  },
  {
    name: 'only-apps-compose',
    message: 'packages never import apps',
    scope: ['packages/*'],
    ignores: [],
    patterns: (depth) => [`^@genai\\/(${appNames.join('|')})(\\/|$)`, `${up(depth)}apps(\\/|$)`],
  },
];

const restrictedSyntax = builtinRules.get('no-restricted-syntax');
const boundaries = {
  rules: Object.fromEntries(boundaryRules.map((rule) => [rule.name, restrictedSyntax])),
};
const checks = { rules: { 'replace-every-escape': restrictedSyntax } };

const escapes = `[*?\\\\'"\`<>&]`;
const replaceFirst = "CallExpression[callee.property.name='replace']";
export const replaceEveryEscape = {
  selector: [
    `${replaceFirst}[arguments.0.value=/^${escapes}$/]`,
    `${replaceFirst} > TemplateLiteral.arguments:first-child[expressions.length=0][quasis.0.value.cooked=/^${escapes}$/]`,
    `${replaceFirst}[arguments.0.regex.pattern=/^\\\\?${escapes}$/][arguments.0.regex.flags!=/g/]`,
  ].join(', '),
  message:
    'replace with one string or a regex without /g changes only the first match; use replaceAll or a /g regex (#1669)',
};

const boundaryBlocks = boundaryRules.flatMap((rule) =>
  rule.scope.flatMap((scope) => {
    const first = scope.split('/').length;
    return Array.from({ length: boundaryDepth - first + 1 }, (_, index) => ({
      files: [`${scope}/${'*/'.repeat(index)}${sources}`],
      ignores: rule.ignores,
      rules: {
        [`boundaries/${rule.name}`]: [
          'error',
          ...rule.patterns(first + index, scope).map((pattern) => ({
            selector: importsMatching(pattern),
            message: `${rule.name}: ${rule.message}`,
          })),
        ],
      },
    }));
  }),
);

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  { plugins: { boundaries, checks } },
  { rules: { 'checks/replace-every-escape': ['error', replaceEveryEscape] } },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        __dirname: 'readonly',
        __filename: 'readonly',
        console: 'readonly',
        process: 'readonly',
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['apps/api/src/**/*.ts', 'apps/worker/src/**/*.ts'],
    ignores: ['**/*.test.ts', '**/*.test-utils.ts', 'apps/api/src/testkit.ts'],
    languageOptions: { parserOptions: { projectService: true } },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  ...boundaryBlocks,
);
