import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

interface Rule {
  [key: string]: unknown;
  matchManagers?: string[];
  matchPackageNames?: string[];
  matchUpdateTypes?: string[];
  matchDepTypes?: string[];
  groupName?: string;
  rangeStrategy?: string;
  automerge?: boolean;
  enabled?: boolean;
  allowedVersions?: string;
}

const config = JSON.parse(
  readFileSync(join(import.meta.dirname, '../.github/renovate.json'), 'utf8'),
) as {
  schedule: string[];
  rebaseWhen?: string;
  vulnerabilityAlerts: Record<string, unknown>;
  lockFileMaintenance: { schedule: string[] };
  packageRules: Rule[];
};

const modelled = new Set([
  'matchManagers',
  'matchPackageNames',
  'matchUpdateTypes',
  'matchDepTypes',
]);

/** What Renovate settles on for an npm package's update: later rules win; other conditions skip a rule. */
const settled = (name: string, updateType: string, depType = 'dependencies') =>
  config.packageRules
    .filter(
      (rule) =>
        Object.keys(rule).every((key) => !key.startsWith('match') || modelled.has(key)) &&
        (!rule.matchManagers || rule.matchManagers.includes('npm')) &&
        (!rule.matchUpdateTypes || rule.matchUpdateTypes.includes(updateType)) &&
        (!rule.matchDepTypes || rule.matchDepTypes.includes(depType)) &&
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
    expect(settled('@digdir/designsystemet-react', 'minor', 'devDependencies')).toMatchObject({
      groupName: 'designsystemet',
    });
  });

  it('groups runtime and dev non-major npm updates apart, both merging themselves', () => {
    expect(settled('hono', 'patch')).toMatchObject({
      groupName: 'npm runtime non-major',
      automerge: true,
    });
    expect(settled('vitest', 'minor', 'devDependencies')).toMatchObject({
      groupName: 'npm dev non-major',
      automerge: true,
    });
  });

  it('leaves the root overrides alone', () => {
    expect(settled('glob', 'major', 'overrides')).toMatchObject({ enabled: false });
    expect(settled('glob', 'patch', 'overrides')).toMatchObject({ enabled: false });
  });

  it('keeps TypeScript below 7', () => {
    expect(settled('typescript', 'major', 'devDependencies')).toMatchObject({
      allowedVersions: '<7',
    });
  });

  it('keeps the local knowledge database on pgvector 0.x', () => {
    const rule = config.packageRules.find((r) =>
      r.matchPackageNames?.includes('pgvector/pgvector'),
    );
    expect(rule).toMatchObject({ matchFileNames: ['compose.yaml'], allowedVersions: '<1' });
  });

  it('updates twice a week and rebases a pull request only when it conflicts', () => {
    expect(config.schedule).toEqual(['* * * * 1,4']);
    expect(config.lockFileMaintenance.schedule).toEqual(['* * * * 1,4']);
    expect(config.rebaseWhen).toBe('conflicted');
  });

  it('opens a security update at once, outside the schedule and without waiting', () => {
    expect(config.vulnerabilityAlerts).toMatchObject({
      schedule: ['at any time'],
      prCreation: 'immediate',
      minimumReleaseAge: null,
    });
  });
});
