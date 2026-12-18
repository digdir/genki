import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

// A fake `az` answers build-params with FAKE_PARAMS and the deployment list with FAKE_NEWEST.
const script = join(import.meta.dirname, 'infra-state.sh');
const hasJq = (() => {
  try {
    execFileSync('jq', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

type Fake = {
  settings?: object;
  generator?: string;
  resources?: object[];
  appsResources?: object[];
  appName?: string;
};
const built = ({
  settings = { postgresSkuName: { value: 'B1ms' }, cpu: { value: '0.5' } },
  generator = '0.49.2',
  resources = [],
  appsResources = [
    {
      type: 'Microsoft.App/containerApps',
      name: 'api',
      properties: { configuration: { ingress: { external: true } } },
    },
  ],
  appName = "[format('{0}-api', parameters('name'))]",
}: Fake = {}) => {
  const stamp = { _generator: { name: 'bicep', version: generator } };
  return JSON.stringify({
    parametersJson: JSON.stringify({ parameters: settings }),
    templateJson: JSON.stringify({
      metadata: stamp,
      parameters: { postgresSkuName: { type: 'string' }, cpu: { type: 'string' } },
      resources: [
        {
          type: 'Microsoft.Resources/deployments',
          name: 'postgres',
          properties: {
            parameters: { skuName: { value: "[parameters('postgresSkuName')]" } },
            template: { metadata: stamp },
          },
        },
        {
          type: 'Microsoft.Resources/deployments',
          name: 'containerapps',
          properties: {
            parameters: { name: { value: 'genai-test' }, cpu: { value: "[parameters('cpu')]" } },
            template: {
              metadata: stamp,
              parameters: { name: { type: 'string' }, cpu: { type: 'string' } },
              resources: appsResources,
              outputs: { appName: { type: 'string', value: appName } },
            },
          },
        },
        ...resources,
      ],
    }),
  });
};
const newest = (state: string, fingerprint: string | null) =>
  JSON.stringify({ state, fingerprint });

describe.skipIf(process.platform === 'win32' || (!hasJq && !process.env.CI))(
  'whether a deploy applies the infrastructure',
  () => {
    let dir = '';
    let fingerprint = '';
    let databaseFingerprint = '';
    const settings = built();
    const state = (
      params: string,
      found: string,
      force?: string,
      databaseNewest?: string,
      servers = '[]',
    ) => {
      const out = execFileSync(
        script,
        ['infra/env/test.bicepparam', 'rg-test', ...(force ? [force] : [])],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${dir}:${process.env.PATH ?? ''}`,
            FAKE_PARAMS: params,
            FAKE_NEWEST: found,
            FAKE_DATABASE_NEWEST: databaseNewest ?? newest('Succeeded', databaseFingerprint),
            FAKE_SERVERS: servers,
            FAKE_ASKED: join(dir, 'asked'),
          },
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
      const value = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(out)?.[1];
      return {
        fingerprint: value('fingerprint') ?? '',
        infrastructure: value('infrastructure'),
        databaseFingerprint: value('databaseFingerprint') ?? '',
        databases: value('databases'),
        postgresCurrentStorageGB: value('postgresCurrentStorageGB'),
        knowledgeCurrentStorageGB: value('knowledgeCurrentStorageGB'),
      };
    };

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'infra-state-'));
      writeFileSync(
        join(dir, 'az'),
        `#!/usr/bin/env bash
if [ "$1 $2" = "bicep build-params" ]; then printf '%s' "$FAKE_PARAMS"; exit 0; fi
if [ "$1 $2 $3" = "deployment group list" ]; then
  printf '%s\\n' "$*" > "$FAKE_ASKED"
  case "$*" in *databaseFingerprint.value*) printf '%s\\n' "$FAKE_DATABASE_NEWEST" ;; *) printf '%s\\n' "$FAKE_NEWEST" ;; esac
  exit 0
fi
if [ "$1 $2 $3" = "postgres flexible-server list" ]; then
  printf '%s\\n' "\${FAKE_SERVERS:-[]}"
  exit 0
fi
exit 1
`,
      );
      chmodSync(join(dir, 'az'), 0o755);
      const initial = state(settings, 'null');
      fingerprint = initial.fingerprint;
      databaseFingerprint = initial.databaseFingerprint;
    });

    it('applies it when no full deploy is recorded', () => {
      expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(state(settings, 'null').infrastructure).toBe('true');
    });

    it('skips it when the newest full deploy succeeded with the same template and settings', () => {
      expect(state(settings, newest('Succeeded', fingerprint)).infrastructure).toBe('false');
    });

    it('applies it when the newest full deploy failed, even with the same fingerprint', () => {
      expect(state(settings, newest('Failed', fingerprint)).infrastructure).toBe('true');
    });

    it('applies it when the newest full deploy has no fingerprint', () => {
      expect(state(settings, newest('Succeeded', null)).infrastructure).toBe('true');
    });

    it('applies it when a setting changed', () => {
      const changed = built({
        settings: { postgresSkuName: { value: 'D2ds' }, cpu: { value: '0.5' } },
      });
      expect(state(changed, newest('Succeeded', fingerprint)).infrastructure).toBe('true');
    });

    it('applies it when only the template changed', () => {
      const changed = built({ resources: [{ name: 'added' }] });
      expect(state(changed, newest('Succeeded', fingerprint)).infrastructure).toBe('true');
    });

    it('skips it when only a setting the container apps alone read changed', () => {
      const changed = built({
        settings: { postgresSkuName: { value: 'B1ms' }, cpu: { value: '1' } },
      });
      expect(state(changed, newest('Succeeded', fingerprint)).infrastructure).toBe('false');
    });

    it('skips it when only the container apps module changed inside', () => {
      const changed = built({
        appsResources: [
          {
            type: 'Microsoft.App/containerApps',
            name: 'api',
            properties: {
              configuration: { ingress: { external: true } },
              template: { replicas: 2 },
            },
          },
        ],
      });
      expect(state(changed, newest('Succeeded', fingerprint)).infrastructure).toBe('false');
    });

    it('applies it when an output of the container apps module that infra reads changed', () => {
      const changed = built({ appName: "[format('{0}-platform-api', parameters('name'))]" });
      expect(state(changed, newest('Succeeded', fingerprint)).infrastructure).toBe('true');
    });

    it('applies it when a container app’s ingress changed, since the alerts and DNS follow its host', () => {
      const changed = built({
        appsResources: [
          {
            type: 'Microsoft.App/containerApps',
            name: 'api',
            properties: { configuration: { ingress: { external: false } } },
          },
        ],
      });
      expect(state(changed, newest('Succeeded', fingerprint)).infrastructure).toBe('true');
    });

    it('applies it when asked to, even when nothing changed', () => {
      expect(state(settings, newest('Succeeded', fingerprint), 'true').infrastructure).toBe('true');
    });

    it('keeps the fingerprint when only the Bicep version changed, in every module', () => {
      expect(state(built({ generator: '0.50.0' }), 'null').fingerprint).toBe(fingerprint);
    });

    it('reads the newest full deploy of main.bicep, failed or not, never a deploy of the apps alone', () => {
      state(settings, 'null');
      const asked = readFileSync(join(dir, 'asked'), 'utf8');
      expect(asked).toContain('properties.parameters.postgresAdminGroupObjectId != null');
      expect(asked).toContain('properties.parameters.deployInfrastructure.value != `false`');
      expect(asked).not.toContain('provisioningState==');
      expect(asked).toContain('sort_by(@, &properties.timestamp) | [-1]');
      expect(asked).toContain('-g rg-test');
    });

    it('skips unchanged databases when an unrelated infrastructure module changes', () => {
      const original = state(settings, 'null');
      const changed = built({
        resources: [
          {
            type: 'Microsoft.Resources/deployments',
            name: 'recorder',
            properties: { template: { resources: [] } },
          },
        ],
      });
      const result = state(
        changed,
        newest('Succeeded', fingerprint),
        undefined,
        newest('Succeeded', original.databaseFingerprint),
      );
      expect(result.infrastructure).toBe('true');
      expect(result.databaseFingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(result.databaseFingerprint).toBe(original.databaseFingerprint);
      expect(result.databases).toBe('false');
    });

    it('reads the newest attempted database apply, including failures, and excludes deployments that skipped databases', () => {
      state(settings, 'null');
      const asked = readFileSync(join(dir, 'asked'), 'utf8');
      expect(asked).toContain('properties.parameters.deployInfrastructure.value != `false`');
      expect(asked).toContain('properties.parameters.deployDatabases.value != `false`');
      expect(asked).toContain('fingerprint: properties.parameters.databaseFingerprint.value');
      expect(asked).toContain('sort_by(@, &properties.timestamp) | [-1]');
      expect(asked).not.toContain('provisioningState==');
    });

    it('applies the databases when their settings change', () => {
      const original = state(settings, 'null');
      const changed = built({
        settings: { postgresSkuName: { value: 'D2ds' }, cpu: { value: '0.5' } },
      });
      expect(
        state(
          changed,
          newest('Succeeded', fingerprint),
          undefined,
          newest('Succeeded', original.databaseFingerprint),
        ).databases,
      ).toBe('true');
    });

    it('applies the databases after a failed database apply, but ignores a failed unrelated apply', () => {
      const original = state(settings, 'null');
      expect(
        state(
          settings,
          newest('Failed', fingerprint),
          undefined,
          newest('Failed', original.databaseFingerprint),
        ).databases,
      ).toBe('true');
      expect(
        state(
          settings,
          newest('Failed', fingerprint),
          undefined,
          newest('Succeeded', original.databaseFingerprint),
        ).databases,
      ).toBe('false');
    });

    it('forces the database apply and treats a missing database fingerprint as needing an apply', () => {
      const original = state(settings, 'null');
      expect(
        state(
          settings,
          newest('Succeeded', fingerprint),
          'true',
          newest('Succeeded', original.databaseFingerprint),
        ).databases,
      ).toBe('true');
      expect(
        state(settings, newest('Succeeded', fingerprint), undefined, newest('Succeeded', null))
          .databases,
      ).toBe('true');
    });

    it('reports the current storage size of both postgres servers', () => {
      const result = state(
        settings,
        newest('Succeeded', fingerprint),
        undefined,
        undefined,
        JSON.stringify([
          { name: 'genai-test-pg-q63pldec6ldck', size: 64 },
          { name: 'genai-test-knowledge-q63pldec6ldck', size: 256 },
        ]),
      );
      expect(result.postgresCurrentStorageGB).toBe('64');
      expect(result.knowledgeCurrentStorageGB).toBe('256');
    });

    it('reports 0 when a postgres server does not exist yet', () => {
      const none = state(settings, newest('Succeeded', fingerprint), undefined, undefined, '[]');
      expect(none.postgresCurrentStorageGB).toBe('0');
      expect(none.knowledgeCurrentStorageGB).toBe('0');

      const onlyPlatform = state(
        settings,
        newest('Succeeded', fingerprint),
        undefined,
        undefined,
        JSON.stringify([{ name: 'genai-test-pg-q63pldec6ldck', size: 32 }]),
      );
      expect(onlyPlatform.postgresCurrentStorageGB).toBe('32');
      expect(onlyPlatform.knowledgeCurrentStorageGB).toBe('0');
    });

    it('ignores restore-drill servers when reading current storage sizes', () => {
      const result = state(
        settings,
        newest('Succeeded', fingerprint),
        undefined,
        undefined,
        JSON.stringify([
          { name: 'genai-test-pg-q63pldec6ldck', size: 32 },
          { name: 'genai-test-pg-restore-drill', size: 512 },
          { name: 'genai-test-knowledge-q63pldec6ldck', size: 256 },
          { name: 'genai-test-knowledge-restore-drill', size: 1024 },
        ]),
      );
      expect(result.postgresCurrentStorageGB).toBe('32');
      expect(result.knowledgeCurrentStorageGB).toBe('256');
    });
  },
);

it('names the container apps module as the fingerprint expects', () => {
  const template = readFileSync(join(import.meta.dirname, '../infra/main.bicep'), 'utf8');
  const filter = readFileSync(join(import.meta.dirname, 'infra-fingerprint.jq'), 'utf8');
  expect(template).toMatch(
    /module apps 'modules\/containerapps\.bicep' = \{\n {2}name: 'containerapps'\n/,
  );
  expect(filter).toContain('.name == "containerapps"');
});
