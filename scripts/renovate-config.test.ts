import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

interface Rule {
  [key: string]: unknown;
  matchManagers?: string[];
  matchPackageNames?: string[];
  matchUpdateTypes?: string[];
  groupName?: string;
  rangeStrategy?: string;
  automerge?: boolean;
}

const config = JSON.parse(
  readFileSync(join(import.meta.dirname, '../.github/renovate.json'), 'utf8'),
) as { packageRules: Rule[] };

const modelled = new Set(['matchManagers', 'matchPackageNames', 'matchUpdateTypes']);

/** What Renovate settles on for an npm package's update: later rules win; other conditions skip a rule. */
const settled = (name: string, updateType: string) =>
  config.packageRules
    .filter(
      (rule) =>
        Object.keys(rule).every((key) => !key.startsWith('match') || modelled.has(key)) &&
        (!rule.matchManagers || rule.matchManagers.includes('npm')) &&
        (!rule.matchUpdateTypes || rule.matchUpdateTypes.includes(updateType)) &&
        (!rule.matchPackageNames ||
          rule.matchPackageNames.some((pattern) =>
            pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name,
          )),
    )
    .reduce<Rule>((all, rule) => ({ ...all, ...rule }), {});

describe('the Renovate configuration', () => {
  it("gives Designsystemet's updates a pinned pull request of their own that waits for a person", () => {
    for (const name of [
      '@digdir/designsystemet',
      '@digdir/designsystemet-css',
      '@digdir/designsystemet-react',
    ])
      for (const updateType of ['minor', 'patch'])
        expect(settled(name, updateType)).toMatchObject({
          groupName: 'designsystemet',
          rangeStrategy: 'pin',
          automerge: false,
        });
    expect(settled('hono', 'patch')).toMatchObject({ groupName: 'npm non-major', automerge: true });
  });
});
