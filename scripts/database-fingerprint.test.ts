import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const hasAz = (() => {
  try {
    execFileSync('az', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

interface Resource {
  type: string;
  name: string;
  condition?: string;
  tags?: object;
  properties: { parameters?: Record<string, unknown>; template?: object };
}
interface Template {
  resources: Resource[];
  parameters: Record<string, { defaultValue?: unknown }>;
}
interface Compiled {
  templateJson: string;
  parametersJson: string;
}

describe.skipIf(!hasAz && !process.env.CI)('the database apply fingerprint', () => {
  let compiled: Compiled;
  let template: Template;
  let settings: { parameters: Record<string, { value: unknown }> };
  const scope = (change?: (t: Template, p: typeof settings) => void) => {
    const t = structuredClone(template);
    const p = structuredClone(settings);
    change?.(t, p);
    return JSON.parse(
      execFileSync(
        'jq',
        ['-S', '--arg', 'scope', 'databases', '-f', join(root, 'scripts/infra-fingerprint.jq')],
        {
          input: JSON.stringify({
            templateJson: JSON.stringify(t),
            parametersJson: JSON.stringify(p),
          }),
          encoding: 'utf8',
          maxBuffer: 8 * 1024 * 1024,
        },
      ),
    ) as { template: Template };
  };
  const module = (t: Template, name: string) => {
    const found = t.resources.find((r) => r.name === name);
    if (!found) throw new Error(`missing module ${name}`);
    return found;
  };

  beforeAll(() => {
    compiled = JSON.parse(
      execFileSync(
        'az',
        ['bicep', 'build-params', '--file', join(root, 'infra/env/test.bicepparam'), '--stdout'],
        {
          encoding: 'utf8',
          maxBuffer: 8 * 1024 * 1024,
          env: { ...process.env, PG_ADMIN_GROUP_OBJECT_ID: 'group', PG_ADMIN_GROUP_NAME: 'group' },
        },
      ),
    ) as Compiled;
    template = JSON.parse(compiled.templateJson) as Template;
    settings = JSON.parse(compiled.parametersJson) as typeof settings;
  }, 60_000);

  it('includes both databases, their networks and the identities that administer them', () => {
    const resources = scope().template.resources;
    expect(
      resources
        .filter((r) => r.type === 'Microsoft.Resources/deployments')
        .map((r) => r.name)
        .sort(),
    ).toEqual(['knowledge-network', 'knowledge-postgres', 'network', 'postgres']);
    expect(
      resources
        .filter((r) => r.type === 'Microsoft.ManagedIdentity/userAssignedIdentities')
        .map((r) => r.name)
        .sort(),
    ).toEqual([
      "[format('{0}-api-id', variables('baseName'))]",
      "[format('{0}-knowledge-admin-id', variables('baseName'))]",
    ]);
  });

  it('does not reapply databases for a hostname or recorder setting change', () => {
    expect(
      scope((_, p) => {
        p.parameters.hostedHostnames = {
          value: [{ hostname: 'example.invalid', tenant: 'test', stage: 'none' }],
        };
        p.parameters.demoRecorderEnabled = { value: true };
      }),
    ).toEqual(scope());
  });

  it('does not reapply databases for a recorder template or app settings change', () => {
    expect(
      scope((t, p) => {
        module(t, 'demo-recorder').properties.template = { resources: [] };
        module(t, 'containerapps').properties.template = { resources: [] };
        p.parameters.cpu = { value: '1' };
      }),
    ).toEqual(scope());
  });

  it("does not reapply databases when the servers' current storage sizes change", () => {
    expect(settings.parameters).not.toHaveProperty('postgresCurrentStorageGB');
    expect(settings.parameters).not.toHaveProperty('knowledgeCurrentStorageGB');
    expect(
      scope((_, p) => {
        p.parameters.postgresCurrentStorageGB = { value: 64 };
        p.parameters.knowledgeCurrentStorageGB = { value: 512 };
      }),
    ).toEqual(scope());
  });

  it.each([
    ['postgresSkuName', 'Standard_D2ds_v5'],
    ['knowledgePostgresSkuName', 'Standard_D4ds_v5'],
    ['postgresStorageSizeGB', 256],
    ['knowledgePostgresPerformanceTier', 'P30'],
    ['postgresAdminGroupObjectId', 'another-group'],
    ['postgresSubnetPrefix', '10.90.2.0/24'],
    ['knowledgeAddressPrefix', '10.91.0.0/24'],
  ])('reapplies databases when %s changes', (name, value) => {
    expect(
      scope((_, p) => {
        p.parameters[name] = { value };
      }),
    ).not.toEqual(scope());
  });

  it('reapplies databases when their module or a transitive network dependency changes', () => {
    for (const name of ['postgres', 'knowledge-postgres', 'network', 'knowledge-network']) {
      expect(
        scope((t) => {
          module(t, name).properties.template = { resources: [] };
        }),
      ).not.toEqual(scope());
    }
  });

  it('reapplies databases when an administrator identity resource changes', () => {
    expect(
      scope((t) => {
        const identity = t.resources.find((r) => r.name.includes("'{0}-knowledge-admin-id'"));
        if (!identity) throw new Error('missing identity');
        identity.tags = { changed: true };
      }),
    ).not.toEqual(scope());
  });

  it('defaults manual applies to include databases and guards each database output when they are skipped', () => {
    expect(template.parameters.deployDatabases?.defaultValue).toBe(true);
    for (const name of ['postgres', 'knowledge-postgres']) {
      expect(module(template, name).condition).toContain("parameters('deployDatabases')");
    }
    const expressions = [...compiled.templateJson.matchAll(/"(\[[^"\n]+)"/g)].map(
      (m) => m[1] ?? '',
    );
    const reads = expressions.filter((e) =>
      /reference\(resourceId\('Microsoft.Resources\/deployments', '(postgres|knowledge-postgres)'\)/.test(
        e,
      ),
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const expression of reads) expect(expression).toContain("parameters('deployDatabases')");
    expect(readFileSync(join(root, '.github/workflows/infra.yml'), 'utf8')).toContain(
      'databaseFingerprint="${{ steps.fingerprint.outputs.databaseFingerprint }}"',
    );
  });
});
