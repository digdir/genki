/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-cycles',
      comment: 'runtime import cycles; cycles made only of type imports vanish at compile time',
      severity: 'error',
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } },
    },
    {
      name: 'contracts-are-leaf',
      comment: 'contracts depend on nothing but the standard library',
      severity: 'error',
      from: { path: '^packages/contracts/', pathNot: '\\.test\\.ts$' },
      to: { pathNot: '^packages/contracts/' },
    },
    {
      name: 'kernel-knows-only-contracts',
      severity: 'error',
      from: { path: '^packages/kernel/', pathNot: '\\.test\\.ts$' },
      to: {
        pathNot: ['^packages/kernel/', '^packages/contracts/', '^node_modules/@genai/contracts'],
      },
    },
    {
      name: 'no-code-execution-in-the-platform',
      comment:
        'ADR 0043: code a model, user or tenant writes runs in agentctl, never in the platform; the one exception is the sandboxed WebAssembly module of ADR 0049',
      severity: 'error',
      from: {
        path: '^(apps/(api|worker)|packages)/',
        pathNot: ['\\.test(-utils)?\\.ts$', '^packages/operations/src/module\\.ts$'],
      },
      to: { path: '^(node:)?(child_process|vm|worker_threads)$' },
    },
    {
      name: 'designsystemet-cli-only-in-tests',
      comment:
        'the theme CSS is built from our own template; the Designsystemet CLI package is a dev dependency for the differential tests',
      severity: 'error',
      from: { pathNot: ['\\.test\\.tsx?$', '^scripts/theme-template\\.ts$'] },
      to: { path: 'node_modules/@digdir/designsystemet/' },
    },
    {
      name: 'vendor-sdks-only-in-providers',
      comment:
        'model, search, database and document library clients may only be imported by provider packages',
      severity: 'error',
      from: { pathNot: '^packages/providers-' },
      to: {
        path: 'node_modules/(openai|@anthropic-ai|pg|pg-boss|postgres|drizzle-orm|@azure|pdfjs-dist|mammoth|hyparquet)/',
      },
    },
    {
      name: 'vendor-providers-only-in-composition',
      comment: 'ADR 0023: vendor-named providers are wired in by composition roots',
      severity: 'error',
      from: {
        pathNot: [
          '^packages/providers-',
          '^packages/composition/',
          '^apps/api/src/(composition|main)\\.ts$',
          '^apps/api/src/composition/',
          '^apps/worker/src/main\\.ts$',
          '^apps/parity/',
          '^packages/[^/]+/src/scripts/',
          '\\.test\\.tsx?$',
        ],
      },
      to: {
        path: '^packages/providers-(openai|anthropic|langfuse|pgvector|pgboss|azure-blob)/',
      },
    },
    {
      name: 'not-unresolvable',
      comment: 'Vite query suffixes such as ?inline are resolved by the bundler',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true, pathNot: '\\?inline$' },
    },
    {
      name: 'only-apps-compose',
      comment: 'packages never import apps',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
  ],
  options: {
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.test.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['source', 'import', 'types', 'default'],
    },
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '^(packages|apps)/[^/]+/dist/' },
  },
};
