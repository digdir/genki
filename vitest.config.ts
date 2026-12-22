import { defaultClientConditions, defaultServerConditions } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { skippedTests, skipVariable } from './scripts/verify-loaded.js';
import ChangedFirst from './scripts/verify-sequencer.js';

process.env.TZ = 'Europe/Oslo';

export default defineConfig({
  resolve: { conditions: ['source', ...defaultClientConditions] },
  ssr: { resolve: { conditions: ['source', ...defaultServerConditions] } },
  test: {
    testTimeout: 15_000,
    // Runs the files verify names in GENKI_VERIFY_FIRST first; without it, vitest's own order.
    sequence: { sequencer: ChangedFirst },
    setupFiles: ['./vitest.setup.ts', './scripts/verify-loaded-setup.ts'],
    // Verify leaves out the tests whose recorded files the change does not touch.
    exclude: [...configDefaults.exclude, ...skippedTests(process.env[skipVariable])],
    // Vite resolves @opentelemetry/api's extensionless ESM build, which Node cannot load.
    server: { deps: { inline: [/@modelcontextprotocol\/(server|core)/, '@opentelemetry/api'] } },
    include: [
      'packages/*/src/**/*.test.ts',
      'packages/*/src/**/*.test.tsx',
      'apps/*/src/**/*.test.ts',
      'apps/*/src/**/*.test.tsx',
      'scripts/**/*.test.ts',
      'examples/*/*.test.ts',
    ],
  },
});
