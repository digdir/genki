import { execFileSync } from 'node:child_process';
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
  scope?: string;
  condition?: string;
  properties: Record<string, unknown> & {
    parameters?: Record<string, { value: unknown }>;
    template?: {
      parameters: Record<string, { defaultValue?: unknown }>;
      resources: Resource[] | Record<string, Resource>;
    };
  };
}

const list = (resources: Resource[] | Record<string, Resource>) =>
  Array.isArray(resources) ? resources : Object.values(resources);

describe.skipIf(!hasAz && !process.env.CI)('the private store for sweep findings', () => {
  let top: Resource[] = [];
  let storage: Resource[] = [];
  let defaults: Record<string, unknown> = {};
  let passed: Record<string, { value: unknown }> = {};
  beforeAll(() => {
    const main = JSON.parse(
      execFileSync('az', ['bicep', 'build', '--file', join(root, 'infra/main.bicep'), '--stdout'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, PG_ADMIN_GROUP_OBJECT_ID: 'group', PG_ADMIN_GROUP_NAME: 'group' },
      }),
    ) as { resources: Resource[] | Record<string, Resource> };
    top = list(main.resources);
    const module = top.find((r) => r.name === 'storage');
    storage = list(module?.properties.template?.resources ?? []);
    passed = module?.properties.parameters ?? {};
    defaults = Object.fromEntries(
      Object.entries(module?.properties.template?.parameters ?? {}).map(([k, v]) => [
        k,
        v.defaultValue,
      ]),
    );
  }, 120_000);

  it('keeps the sealed findings in a container no one can read without a role', () => {
    expect(defaults.securitySweepContainerName).toBe('security-sweep');
    const container = storage.find((r) =>
      JSON.stringify(r.name).includes("parameters('securitySweepContainerName')"),
    );
    expect(container?.type).toBe('Microsoft.Storage/storageAccounts/blobServices/containers');
    expect(container?.properties).toEqual({ publicAccess: 'None' });
    const account = storage.find((r) => r.type === 'Microsoft.Storage/storageAccounts');
    expect(account?.properties).toMatchObject({ allowBlobPublicAccess: false });
  });

  it('deletes sealed findings and their versions 30 days after they were written', () => {
    expect(defaults.securitySweepRetentionDays).toBe(30);
    const policy = storage.find(
      (r) => r.type === 'Microsoft.Storage/storageAccounts/managementPolicies',
    );
    const { rules } = policy?.properties.policy as {
      rules: { name: string; enabled: boolean; definition: unknown }[];
    };
    const days = { daysAfterCreationGreaterThan: "[parameters('securitySweepRetentionDays')]" };
    expect(rules.find((r) => r.name === 'security-sweep-findings')).toMatchObject({
      enabled: true,
      definition: {
        filters: { prefixMatch: ["[format('{0}/', parameters('securitySweepContainerName'))]"] },
        actions: { baseBlob: { delete: days }, version: { delete: days } },
      },
    });
  });

  it('gives Storage Blob Data Contributor on the security-sweep container only to the sweep writer identity, never the account', () => {
    expect(passed.securitySweepWriterPrincipalId?.value).toBe(
      "[reference(resourceId('Microsoft.ManagedIdentity/userAssignedIdentities', format('{0}-sweep-writer-id', variables('baseName'))), '2023-01-31').principalId]",
    );
    const grants = storage.filter(
      (r) =>
        r.type === 'Microsoft.Authorization/roleAssignments' &&
        JSON.stringify(r.properties).includes('securitySweepWriterPrincipalId'),
    );
    expect(grants).toHaveLength(1);
    expect(grants[0]?.scope).toBe(
      "[resourceId('Microsoft.Storage/storageAccounts/blobServices/containers', parameters('name'), 'default', parameters('securitySweepContainerName'))]",
    );
    expect(grants[0]?.properties).toMatchObject({
      principalType: 'ServicePrincipal',
      roleDefinitionId:
        "[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', variables('blobDataContributor'))]",
    });
    const elsewhere = top.filter(
      (r) =>
        r.name !== 'storage' &&
        JSON.stringify(r).includes('-sweep-writer-id') &&
        r.type !== 'Microsoft.ManagedIdentity/userAssignedIdentities' &&
        r.type !== 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials',
    );
    expect(elsewhere).toEqual([]);
  });

  it('trusts the sweep writer identity only for runs on main, never for anything a pull request can present', () => {
    const trusts = top.filter(
      (r) =>
        r.type ===
          'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials' &&
        JSON.stringify(r.name).includes('-sweep-writer-id'),
    );
    expect(trusts).toHaveLength(1);
    expect(trusts[0]?.properties).toEqual({
      issuer: 'https://token.actions.githubusercontent.com',
      subject: 'repo:digdir@51157288/genki@1411915404:ref:refs/heads/main',
      audiences: ['api://AzureADTokenExchange'],
    });
  });
});
