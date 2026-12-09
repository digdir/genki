import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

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
  condition?: unknown;
  properties: Record<string, unknown> & {
    template?: { resources: Resource[]; variables?: Record<string, unknown> };
    roleDefinitionId?: string;
    principalId?: string;
  };
}
interface Built {
  parameters: Record<string, { defaultValue?: unknown }>;
  resources: Resource[];
}

const acrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d';
const acrPush = '8311e382-0749-4cb8-b61a-304f252e45ec';
const secretsUser = '4633458b-17de-408a-b874-0445c86b69e6';

describe.skipIf(!hasAz && !process.env.CI)('the CI runners in Azure', () => {
  let built: Built | undefined;
  beforeAll(() => {
    built = JSON.parse(
      execFileSync(
        'az',
        ['bicep', 'build', '--file', join(root, 'infra/ci-runners.bicep'), '--stdout'],
        {
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
        },
      ),
    ) as Built;
  }, 120_000);
  const main = (): Built => {
    if (!built) throw new Error('the template did not build');
    return built;
  };
  const module = (name: string) => {
    const found = main().resources.find((r) => r.name === name);
    if (!found?.properties.template) throw new Error(`no module ${name}`);
    return found.properties.template;
  };
  const runners = () => module('ci-runners').resources;
  const of = (type: string) => runners().filter((r) => r.type === type);
  const roles = () => of('Microsoft.Authorization/roleAssignments');
  const held = (identity: string) =>
    roles().filter((r) =>
      r.properties.principalId?.includes(`'{0}-${identity}', parameters('name')`),
    );

  it('lives in a resource group of its own, apart from genki’s', () => {
    expect(
      main().resources.find((r) => r.type === 'Microsoft.Resources/resourceGroups')?.name,
    ).toBe("[parameters('resourceGroupName')]");
    expect(main().parameters.resourceGroupName?.defaultValue).toBe('rg-genki-ci-runners-noe');
    expect(JSON.stringify(main())).not.toMatch(
      /rg-genki-test|genai-test|DBforPostgreSQL|-kv-|hostkv/,
    );
  });

  it('gives the runner identity AcrPull on its registry and Secrets User on the one credential secret, and nothing else', () => {
    const runner = held('runner-id');
    expect(runner).toHaveLength(2);
    const [pull, secret] = runner;
    expect(pull?.properties.roleDefinitionId).toContain("variables('acrPull')");
    expect(pull?.scope).toContain("'Microsoft.ContainerRegistry/registries'");
    expect(secret?.properties.roleDefinitionId).toContain("variables('secretsUser')");
    expect(secret?.scope).toBe(
      "[resourceId('Microsoft.KeyVault/vaults/secrets', take(format('genki-ci-{0}', variables('suffix')), 24), parameters('credentialSecretName'))]",
    );
    const variables = module('ci-runners').variables ?? {};
    expect(variables.acrPull).toBe(acrPull);
    expect(variables.secretsUser).toBe(secretsUser);
  });

  it('gives the push identity only AcrPush on the runner registry, from the ci-runners environment', () => {
    const push = held('push-id');
    expect(push.map((r) => r.properties.roleDefinitionId)).toEqual([
      expect.stringContaining("variables('acrPush')"),
    ]);
    expect(module('ci-runners').variables?.acrPush).toBe(acrPush);
    expect(roles()).toHaveLength(3);
    const federated = of(
      'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials',
    );
    expect(federated.map((r) => r.properties.subject)).toEqual([
      'repo:digdir/genki:environment:ci-runners',
    ]);
  });

  it('starts one ephemeral runner per queued job, scales to zero, in a small and a large size', () => {
    const jobs = of('Microsoft.App/jobs');
    const runnerJob = jobs.find((r) => r.name.includes('runner-'));
    const text = JSON.stringify(runnerJob);
    expect(text).toContain('"type":"github-runner"');
    expect(text).toContain('"minExecutions":0');
    expect(text).toContain('"maxExecutions":"[variables(\'sizes\')[copyIndex()].maxExecutions]"');
    expect(text).toContain('"parallelism":1');
    expect(JSON.stringify(module('ci-runners').variables?.sizes)).toBe(
      JSON.stringify([
        {
          size: 'small',
          cpu: '1.0',
          memory: '2Gi',
          maxExecutions: "[parameters('smallMaxExecutions')]",
        },
        {
          size: 'large',
          cpu: '4.0',
          memory: '8Gi',
          maxExecutions: "[parameters('largeMaxExecutions')]",
        },
      ]),
    );
    expect(read('docker/ci-runner/start-runner.sh')).toMatch(/--ephemeral/);
  });

  it('reads the GitHub credential from Key Vault by reference and keeps the identity out of the container', () => {
    for (const job of of('Microsoft.App/jobs')) {
      const configuration = job.properties.configuration as {
        secrets?: { keyVaultUrl?: string; value?: unknown }[];
        identitySettings?: { lifecycle: string }[];
      };
      for (const secret of configuration.secrets ?? []) {
        expect(secret.keyVaultUrl).toBeTruthy();
        expect(secret.value).toBeUndefined();
      }
      expect(configuration.identitySettings?.map((s) => s.lifecycle)).toEqual(['None']);
    }
  });

  it('keeps the jobs and the secret read off until the credential and the image are in place', () => {
    expect(main().parameters.jobsEnabled?.defaultValue).toBe(false);
    for (const job of of('Microsoft.App/jobs'))
      expect(job.condition).toBe("[parameters('jobsEnabled')]");
    expect(held('runner-id')[1]?.condition).toBe("[parameters('jobsEnabled')]");
  });

  it('mounts a cache share that only the runner subnet reaches, with no account keys, and purges it weekly', () => {
    const account = of('Microsoft.Storage/storageAccounts')[0];
    const properties = account?.properties as {
      allowSharedKeyAccess: boolean;
      networkAcls: { defaultAction: string; virtualNetworkRules: unknown[] };
    };
    expect(properties.allowSharedKeyAccess).toBe(false);
    expect(properties.networkAcls.defaultAction).toBe('Deny');
    expect(properties.networkAcls.virtualNetworkRules).toHaveLength(1);
    const purge = of('Microsoft.App/jobs').find((r) => r.name.includes('cache-purge'));
    expect(JSON.stringify(purge)).toContain('"cronExpression":"0 3 * * 0"');
    expect(JSON.stringify(purge)).not.toContain('github-credential');
  });

  it('alerts genki’s action group at 3,500 and 5,000 kr a month on the runner resource group', () => {
    expect(main().parameters.budgetAmount?.defaultValue).toBe(5000);
    const budget = main().resources.find((r) => r.name === 'ci-runners-budget');
    const notifications = (
      budget?.properties.parameters as { notifications: { value: { threshold: number }[] } }
    ).notifications.value;
    expect(notifications.map((n) => (n.threshold / 100) * 5000)).toEqual([3500, 5000]);
  });

  it('builds the runner image from a base pinned by digest, with the job-started hook set', () => {
    expect(read('docker/ci-runner/Dockerfile')).toMatch(
      /^FROM ghcr\.io\/actions\/actions-runner:[\d.]+@sha256:[0-9a-f]{64}$/m,
    );
    expect(read('docker/ci-runner/entrypoint.sh')).toContain(
      'ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/genki-runner/job-started.sh',
    );
    expect(read('.github/workflows/ci-runner-image.yml')).toContain(
      "if: github.repository == 'digdir/genki' && github.ref == 'refs/heads/main'",
    );
  });

  it('builds the image with only what AcrPush allows, never reading the registry through Azure Resource Manager', () => {
    const workflow = read('.github/workflows/ci-runner-image.yml');
    expect(workflow).not.toMatch(/az acr show/);
    expect(workflow).toContain('echo "server=${ACR}.azurecr.io"');
  });
});
