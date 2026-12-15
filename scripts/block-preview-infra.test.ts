import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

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
  identity?: { type: string; userAssignedIdentities: Record<string, unknown> };
  properties: Record<string, unknown>;
}

const build = (file: string) =>
  JSON.parse(
    execFileSync('az', ['bicep', 'build', '--file', join(root, file), '--stdout'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  ) as { resources: Resource[]; parameters: Record<string, { defaultValue?: unknown }> };

describe.skipIf(!hasAz)('the block preview renderer in Azure', () => {
  const module = hasAz ? build('infra/modules/block-preview.bicep') : { resources: [] };
  const of = (type: string) => module.resources.filter((r) => r.type === type);

  it('takes requests only from inside the environment', () => {
    const [app] = of('Microsoft.App/containerApps');
    const configuration = app?.properties.configuration as {
      ingress: { external: boolean };
      identitySettings: { lifecycle: string }[];
    };

    expect(configuration.ingress.external).toBe(false);
    expect(configuration.identitySettings).toEqual([
      expect.objectContaining({ lifecycle: 'None' }),
    ]);
  });

  it('runs with an identity of its own that may pull its image and read only its token', () => {
    const [app] = of('Microsoft.App/containerApps');
    const roles = of('Microsoft.Authorization/roleAssignments');

    expect(Object.keys(app?.identity?.userAssignedIdentities ?? {})).toEqual([
      "[format('{0}', resourceId('Microsoft.ManagedIdentity/userAssignedIdentities', format('{0}-block-preview', parameters('name'))))]",
    ]);
    expect(roles.map((r) => r.scope)).toEqual([
      "[resourceId('Microsoft.ContainerRegistry/registries', parameters('registryName'))]",
      "[resourceId('Microsoft.KeyVault/vaults/secrets', parameters('vaultName'), parameters('tokenSecretName'))]",
    ]);
  });

  it('gives the renderer address and token to the API and to no other app', () => {
    const apps = build('infra/modules/containerapps.bicep').resources.filter(
      (r) => r.type === 'Microsoft.App/containerApps',
    );
    const holding = apps
      .filter((r) =>
        ["variables('blockPreviewSecret')", "variables('blockPreviewEnv')"].some((v) =>
          JSON.stringify(r.properties).includes(v),
        ),
      )
      .map((r) => r.name);

    expect(holding).toEqual(["[format('{0}-api', parameters('name'))]"]);
  });

  it('stays off unless it is turned on with an image', () => {
    const main = build('infra/main.bicep');

    expect(main.parameters.blockPreviewEnabled?.defaultValue).toBe(false);
    expect(main.parameters.blockPreviewImage?.defaultValue).toBe('');
  });
});
