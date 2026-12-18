import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

// The knowledge server's disk performance tier (issue 599); see infra/README.md, "Disk tier".

const root = join(import.meta.dirname, '..');

// Checked as Azure gets it, as in worker-resources.test.ts: GitHub's runners have the Azure CLI.
const hasAz = (() => {
  try {
    execFileSync('az', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const bicep = (args: string[]) =>
  execFileSync('az', ['bicep', ...args, '--stdout'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    // The parameter files read these without a default.
    env: { ...process.env, PG_ADMIN_GROUP_OBJECT_ID: 'group', PG_ADMIN_GROUP_NAME: 'group' },
  });

interface Module {
  name: string;
  properties: {
    parameters: Record<string, { value: unknown }>;
    template: { resources: { type: string; properties: { storage?: unknown } }[] };
  };
}

describe.skipIf(!hasAz && !process.env.CI)("the knowledge server's disk tier", () => {
  let modules: Module[] | undefined;
  let testTier: unknown;
  let testKnowledgeStorage: unknown;
  // `az bicep build` takes several seconds, so once, outside any test's timeout
  beforeAll(() => {
    modules = (
      JSON.parse(bicep(['build', '--file', join(root, 'infra/main.bicep')])) as {
        resources: Module[];
      }
    ).resources;
    const built = JSON.parse(
      bicep(['build-params', '--file', join(root, 'infra/env/test.bicepparam')]),
    ) as { parametersJson: string };
    const { parameters } = JSON.parse(built.parametersJson) as {
      parameters: Record<string, { value: unknown }>;
    };
    testTier = parameters.knowledgePostgresPerformanceTier?.value;
    testKnowledgeStorage = parameters.knowledgePostgresStorageSizeGB?.value;
  }, 120_000);
  const postgres = (name: string) => {
    const found = modules?.find((m) => m.name === name);
    if (!found) throw new Error(`no ${name} module in the template`);
    return found;
  };
  const storage = (name: string) =>
    JSON.stringify(
      postgres(name).properties.template.resources.find(
        (r) => r.type === 'Microsoft.DBforPostgreSQL/flexibleServers',
      )?.properties.storage,
    );

  const variables = (name: string) =>
    (postgres(name).properties.template as { variables?: Record<string, unknown> }).variables ?? {};

  it("the knowledge server's performance tier comes from the environment's parameters", () => {
    expect(postgres('knowledge-postgres').properties.parameters.performanceTier).toEqual({
      value: "[parameters('knowledgePostgresPerformanceTier')]",
    });
    expect(storage('knowledge-postgres')).toContain(
      "createObject('tier', variables('effectivePerformanceTier'))",
    );
    // Chosen from two weeks of measured load at P30 (issue 599).
    expect(testTier).toBe('P20');
    // Autogrow raised test's knowledge disk to 256 GB on 2026-12-14.
    expect(testKnowledgeStorage).toBe(256);
  });

  it("leaving the tier out keeps the server's current tier", () => {
    // An empty tier sends no `tier` at all, as the template did before it took one.
    expect(storage('knowledge-postgres')).toContain(
      "if(empty(parameters('performanceTier')), createObject(), createObject('tier', variables('effectivePerformanceTier')))",
    );
    expect(postgres('postgres').properties.parameters).not.toHaveProperty('performanceTier');
    expect(readdirSync(join(root, 'infra/env')).filter((f) => f.endsWith('.bicepparam'))).toEqual([
      'test.bicepparam',
    ]);
  });

  it('never asks for a smaller disk than the server has', () => {
    expect(postgres('postgres').properties.parameters.currentStorageSizeGB).toEqual({
      value: "[parameters('postgresCurrentStorageGB')]",
    });
    expect(postgres('knowledge-postgres').properties.parameters.currentStorageSizeGB).toEqual({
      value: "[parameters('knowledgeCurrentStorageGB')]",
    });
    for (const name of ['postgres', 'knowledge-postgres']) {
      expect(variables(name).effectiveStorageSizeGB).toBe(
        "[max(parameters('storageSizeGB'), parameters('currentStorageSizeGB'))]",
      );
      expect(storage(name)).toContain("variables('effectiveStorageSizeGB')");
    }
  });

  it("raises a pinned performance tier to the disk size's floor when autogrow passes it", () => {
    const vars = variables('knowledge-postgres');
    expect(vars.tiers).toEqual([
      'P1',
      'P2',
      'P3',
      'P4',
      'P6',
      'P10',
      'P15',
      'P20',
      'P30',
      'P40',
      'P50',
      'P60',
      'P70',
      'P80',
    ]);
    expect(vars.effectivePerformanceTier).toBe(
      "[if(empty(parameters('performanceTier')), '', variables('tiers')[max(indexOf(variables('tiers'), parameters('performanceTier')), variables('minTierIndex'))])]",
    );
    const minTier = String(vars.minTierIndex);
    // Boundaries where Azure's minimum tier steps up: <=32->P4[3], >32->P6[4], ..., >512->P30[8], ..., >16384->P80[13].
    for (const [threshold, index] of [
      [32, 4],
      [64, 5],
      [128, 6],
      [256, 7],
      [512, 8],
      [1024, 9],
      [2048, 10],
      [4096, 11],
      [8192, 12],
      [16384, 13],
    ] as const) {
      expect(minTier).toContain(
        `if(greater(variables('effectiveStorageSizeGB'), ${threshold}), ${index}, `,
      );
    }
    expect(minTier).toMatch(/, 3\)+]$/);
  });
});
