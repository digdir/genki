import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { poolHours } from './ci-runner-route.js';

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

  const pool = () => {
    const found = of('Microsoft.Compute/virtualMachineScaleSets')[0];
    if (!found) throw new Error('no scale set');
    return found;
  };
  const host = () => read('infra/modules/ci-runner-host.yaml');

  it('runs a scale set of 2 to 3 VMs with no public address, leaving only through its NAT gateway', () => {
    expect(main().parameters.instanceCount?.defaultValue).toBe(2);
    expect(main().parameters.runnersPerVm?.defaultValue).toBe(3);
    const text = JSON.stringify(pool().properties);
    expect(text).not.toContain('publicIPAddressConfiguration');
    const subnet = JSON.stringify(of('Microsoft.Network/virtualNetworks')[0]?.properties);
    expect(subnet).toContain('"defaultOutboundAccess":false');
    expect(subnet).toContain('natGateway');
    const nsg = JSON.stringify(of('Microsoft.Network/networkSecurityGroups')[0]?.properties);
    expect(nsg).toContain('"direction":"Inbound","access":"Deny"');
    expect(of('Microsoft.Network/publicIPAddresses')).toHaveLength(1);
  });

  it('scales the pool to its size at 07:00 and to zero at 18:00 Oslo time, Monday to Friday', () => {
    const variables = module('ci-runners').variables ?? {};
    expect(variables.scaleOutHour).toBe(7);
    expect(variables.scaleInHour).toBe(18);
    expect(variables.weekdays).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']);
    const schedule = of('Microsoft.Insights/autoscalesettings')[0];
    const profiles = (
      schedule?.properties as {
        profiles: {
          name: string;
          capacity: Record<string, string>;
          recurrence: { schedule: { timeZone: string; hours: string[] } };
        }[];
      }
    ).profiles;
    expect(profiles.map((p) => p.name)).toEqual(['weekday-hours', 'off-hours']);
    expect(profiles[1]?.capacity).toEqual({ minimum: '0', maximum: '0', default: '0' });
    expect(profiles[0]?.capacity.minimum).toBe("[string(parameters('instanceCount'))]");
    for (const p of profiles)
      expect(p.recurrence.schedule.timeZone).toBe('W. Europe Standard Time');
  });

  it('routes to the pool only inside the hours it is up, with time to boot and to finish', () => {
    const variables = module('ci-runners').variables ?? {};
    const from = poolHours.from.hour * 60 + poolHours.from.minute;
    const until = poolHours.until.hour * 60 + poolHours.until.minute;
    expect(from - Number(variables.scaleOutHour) * 60).toBeGreaterThanOrEqual(15);
    expect(Number(variables.scaleInHour) * 60 - until).toBeGreaterThanOrEqual(30);
  });

  it('runs each job in a fresh sysbox container that is removed after it, never privileged', () => {
    const text = host();
    expect(text).toContain('docker create --rm --runtime=sysbox-runc');
    expect(text).not.toMatch(/--privileged|docker\.sock/);
    expect(text).toContain(
      "echo '50cde0e1124c2f028792ca66ab6b3949730ec38768dca1ef93d669802275ddd9  /tmp/sysbox.deb' | sha256sum -c -",
    );
  });

  it('hands the container a single-use JIT runner config as a root-only file, never a registration token or an environment variable', () => {
    const text = host();
    expect(text).toContain('/generate-jitconfig');
    expect(text).not.toMatch(/registration-token|--env-file|\s-e\s|--env\s/);
    expect(text).toContain('umask 077');
    expect(text).toContain(
      'docker cp "$handover/jitconfig" "genki-runner-$slot:/run/genki-jitconfig"',
    );
    const entrypoint = read('docker/ci-runner/entrypoint.sh');
    expect(entrypoint).toContain('jitconfig=$(cat "$handover")\nrm -f "$handover"');
    expect(entrypoint.indexOf('rm -f "$handover"')).toBeLessThan(entrypoint.indexOf('setpriv'));
    expect(entrypoint).not.toContain('RUNNER_TOKEN');
    expect(read('docker/ci-runner/start-runner.sh')).toContain('exec ./run.sh --jitconfig "$1"');
  });

  it('shares no writable cache between jobs: a job’s container mounts nothing from the VM', () => {
    const text = host();
    const run = text.slice(
      text.indexOf('docker create --rm'),
      text.indexOf('"$IMAGE"', text.indexOf('docker create --rm')),
    );
    expect(run).not.toMatch(/(^|\s)(-v|--volume|--mount)\s/);
    expect(text).not.toContain('genki-cache');
    expect(read('docker/ci-runner/entrypoint.sh')).not.toContain('npm_config_cache');
  });

  it('registers runners only in the runner group genki limited to selected repositories, and fails closed otherwise', () => {
    const text = host();
    expect(text).toContain('select(.name == "genki" and .visibility == "selected")');
    expect(text).toContain('if length == 1 then .[0].id else error(');
  });

  it('removes the just-made runner from GitHub when its container cannot be created or handed its config', () => {
    const text = host();
    const failure = text.slice(text.indexOf('if [ "$status" -ne 0 ]; then'));
    expect(failure.indexOf('remove_runner "$runner_id"')).toBeGreaterThan(0);
    expect(failure.indexOf('remove_runner "$runner_id"')).toBeLessThan(failure.indexOf('return 1'));
    expect(text).toContain('-X DELETE');
    expect(text).toContain('"$(runners_api)/$1"');
  });

  it('lets only the pool’s NAT address reach the runner vault', () => {
    const vault = of('Microsoft.KeyVault/vaults')[0];
    expect((vault?.properties as { networkAcls: unknown }).networkAcls).toEqual({
      defaultAction: 'Deny',
      bypass: 'None',
      ipRules: [
        {
          value:
            "[reference(resourceId('Microsoft.Network/publicIPAddresses', format('{0}-outbound-ip', parameters('name'))), '2024-05-01').ipAddress]",
        },
      ],
    });
  });

  it('keeps runner containers away from instance metadata, the wire server, each other and the other VMs', () => {
    const text = host();
    expect(text).toContain('iptables -A DOCKER-USER -d 169.254.169.254 -j DROP');
    expect(text).toContain('iptables -A DOCKER-USER -d 168.63.129.16 -j DROP');
    expect(text).toContain('iptables -A DOCKER-USER -d "$VNET" -j DROP');
    expect(text).toContain('{"icc": false');
    expect(text).toContain('systemctl disable --now ssh.socket ssh.service');
    const os = JSON.stringify(pool().properties);
    expect(os).toContain('"disablePasswordAuthentication":true');
    expect(os).toContain('"option":"Local"');
    expect(os).toContain('"securityType":"TrustedLaunch"');
  });

  it('keeps the pool, its schedule and the secret read off until the credential and the image are in place', () => {
    expect(main().parameters.poolEnabled?.defaultValue).toBe(false);
    expect(pool().condition).toBe("[parameters('poolEnabled')]");
    expect(of('Microsoft.Insights/autoscalesettings')[0]?.condition).toBe(
      "[parameters('poolEnabled')]",
    );
    expect(held('runner-id')[1]?.condition).toBe("[parameters('poolEnabled')]");
    expect(of('Microsoft.App/jobs')).toHaveLength(0);
    expect(of('Microsoft.Storage/storageAccounts')).toHaveLength(0);
  });

  it('alerts genki’s action group at 1,500 and 2,500 kr a month on the runner resource group', () => {
    expect(main().parameters.budgetAmount?.defaultValue).toBe(2500);
    const budget = main().resources.find((r) => r.name === 'ci-runners-budget');
    const notifications = (
      budget?.properties.parameters as { notifications: { value: { threshold: number }[] } }
    ).notifications.value;
    expect(notifications.map((n) => (n.threshold / 100) * 2500)).toEqual([1500, 2500]);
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
