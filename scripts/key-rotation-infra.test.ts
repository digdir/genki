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

const bicep = (file: string) =>
  JSON.parse(
    execFileSync('az', ['bicep', 'build', '--file', join(root, file), '--stdout'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }),
  ) as Template;

interface Resource {
  type: string;
  name: string;
  condition?: unknown;
  copy?: { input?: unknown };
  properties: Record<string, unknown>;
}

interface Template {
  parameters: Record<string, { defaultValue?: unknown }>;
  variables: Record<string, unknown>;
  resources: Resource[] | Record<string, Resource>;
}

const list = (resources: Template['resources']) =>
  Array.isArray(resources) ? resources : Object.values(resources);
const text = (value: unknown) => JSON.stringify(value);

describe.skipIf(!hasAz && !process.env.CI)('key expiry alerts and the key age reader', () => {
  let alerts: Template;
  let vault: Template;
  let main: Template;
  beforeAll(() => {
    alerts = bicep('infra/modules/alerts.bicep');
    vault = bicep('infra/modules/keyvault.bicep');
    main = bicep('infra/main.bicep');
  }, 240_000);

  it("sends Key Vault SecretNearExpiry and SecretExpired events to the operators' action group", () => {
    const topic = list(alerts.resources).find((r) => r.type === 'Microsoft.EventGrid/systemTopics');
    expect(topic?.properties).toMatchObject({ topicType: 'Microsoft.KeyVault.vaults' });
    const subscription = list(alerts.resources).find(
      (r) => r.type === 'Microsoft.EventGrid/systemTopics/eventSubscriptions',
    );
    expect(text(subscription?.properties)).toContain('MonitorAlert');
    expect(text(subscription?.properties)).toContain(
      "resourceId('Microsoft.Insights/actionGroups'",
    );
    const events = alerts.variables.secretExpiryAlerts as { event: string; severity: number }[];
    expect(events).toEqual([
      expect.objectContaining({ event: 'Microsoft.KeyVault.SecretNearExpiry', severity: 2 }),
      expect.objectContaining({ event: 'Microsoft.KeyVault.SecretExpired', severity: 1 }),
    ]);
  });

  it('raises every expiry alert, and mails it only at a severity the environment mails, like every other alert', () => {
    const subscription = list(alerts.resources).find(
      (r) => r.type === 'Microsoft.EventGrid/systemTopics/eventSubscriptions',
    );
    expect(text(subscription?.condition)).not.toContain("parameters('mailMaxSeverity')");
    expect(text(subscription?.properties)).toContain("parameters('mailMaxSeverity')");
  });

  it("points the expiry alerts at genki's vault", () => {
    const module = list(main.resources).find((r) => r.name === 'alerts');
    expect(text(module?.properties)).toContain(
      '"keyVaultName":{"value":"[variables(\'vaultName\')]"}',
    );
  });

  it('gives the key age identity Key Vault Reader, which reads metadata but never values, and nothing when unset', () => {
    const reader = list(vault.resources).find(
      (r) =>
        r.type === 'Microsoft.Authorization/roleAssignments' &&
        text(r.properties).includes("variables('vaultReader')"),
    );
    expect(vault.variables.vaultReader).toBe('21090545-7ca7-4776-b22c-e363652d74d2');
    expect(text(reader?.condition)).toContain(
      "not(empty(parameters('metadataReaderPrincipalId')))",
    );
    expect(vault.parameters.metadataReaderPrincipalId?.defaultValue).toBe('');
    const module = list(main.resources).find((r) => r.name === 'keyvault');
    expect(text(module?.properties)).toContain(
      '"metadataReaderPrincipalId":{"value":"[parameters(\'keyAgeReaderPrincipalId\')]"}',
    );
  });
});
