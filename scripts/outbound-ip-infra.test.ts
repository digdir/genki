import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');

// Checked as Azure gets it, as in worker-resources.test.ts: GitHub's runners have the Azure CLI, so CI never skips it.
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
  sku?: { name: string; tier?: string };
  dependsOn?: string[];
  properties: Record<string, unknown>;
}

interface Template {
  resources: Resource[];
  variables?: Record<string, unknown>;
  outputs: Record<string, { type: string; value: string }>;
}

const build = (file: string) =>
  JSON.parse(
    execFileSync('az', ['bicep', 'build', '--file', join(root, file), '--stdout'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  ) as Template;

describe.skipIf(!hasAz && !process.env.CI)("genki's one fixed outbound address in Azure", () => {
  const built: Partial<Record<'network' | 'main' | 'containerapps', Template>> = {};
  // `az bicep build` takes several seconds, so once, outside any test's timeout
  beforeAll(() => {
    built.network = build('infra/modules/network.bicep');
    built.main = build('infra/main.bicep');
    built.containerapps = build('infra/modules/containerapps.bicep');
  }, 120_000);
  const template = (name: keyof typeof built): Template => {
    const t = built[name];
    if (!t) throw new Error(`${name} did not build`);
    return t;
  };
  const of = (template: Template, type: string) =>
    template.resources.filter((r) => r.type === type);
  // The subnets compile to one concat() expression, so each is read from the variable it is built from.
  const subnets = () => {
    const network = template('network');
    const [vnet] = of(network, 'Microsoft.Network/virtualNetworks');
    expect(vnet?.properties.subnets).toBe(
      "[concat(createArray(variables('appsSubnet'), variables('postgresSubnet')), if(empty(parameters('endpointsSubnetPrefix')), createArray(), createArray(variables('endpointsSubnet'))))]",
    );
    return ['appsSubnet', 'postgresSubnet', 'endpointsSubnet'].map(
      (v) =>
        network.variables?.[v] as { name: string; properties: { natGateway?: { id: string } } },
    );
  };
  const natId = "[resourceId('Microsoft.Network/natGateways', parameters('natGatewayName'))]";

  it('sends every outbound call from the apps subnet through a NAT gateway', () => {
    const apps = subnets().find((s) => s.name === 'apps');

    expect(of(template('network'), 'Microsoft.Network/natGateways')).toHaveLength(1);
    expect(apps?.properties.natGateway).toEqual({ id: natId });
  });

  it('creates the NAT gateway before the virtual network puts it on the apps subnet', () => {
    const [vnet] = of(template('network'), 'Microsoft.Network/virtualNetworks');

    expect(vnet?.dependsOn).toContain(natId);
  });

  it('uses the Standard NAT gateway SKU, since Container Apps does not support StandardV2', () => {
    const [nat] = of(template('network'), 'Microsoft.Network/natGateways');

    expect(nat?.sku).toEqual({ name: 'Standard' });
  });

  it('gives the NAT gateway exactly one Standard static IPv4 public address', () => {
    const network = template('network');
    const [nat] = of(network, 'Microsoft.Network/natGateways');
    const ips = of(network, 'Microsoft.Network/publicIPAddresses');

    expect(ips).toHaveLength(1);
    expect(ips[0]?.sku).toEqual({ name: 'Standard', tier: 'Regional' });
    expect(ips[0]?.properties).toMatchObject({
      publicIPAllocationMethod: 'Static',
      publicIPAddressVersion: 'IPv4',
    });
    expect(nat?.properties.publicIpAddresses).toEqual([
      { id: "[resourceId('Microsoft.Network/publicIPAddresses', parameters('outboundIpName'))]" },
    ]);
    // A prefix would add addresses beside the one a source allows.
    expect(nat?.properties.publicIpPrefixes).toBeUndefined();
    expect(of(network, 'Microsoft.Network/publicIPPrefixes')).toEqual([]);
  });

  it('keeps the postgres and endpoints subnets off the NAT gateway', () => {
    const others = subnets().filter((s) => s.name !== 'apps');

    expect(others.map((s) => s.name)).toEqual(['postgres', 'endpoints']);
    expect(others.map((s) => s.properties.natGateway)).toEqual([undefined, undefined]);
  });

  it('outputs the outbound address on infra deploys and on apps-only deploys', () => {
    const main = template('main');

    expect(template('network').outputs.outboundIp?.value).toBe(
      "[reference(resourceId('Microsoft.Network/publicIPAddresses', parameters('outboundIpName')), '2024-05-01').ipAddress]",
    );
    expect(main.outputs.outboundIp?.value).toBe(
      "[if(variables('infra'), reference(resourceId('Microsoft.Resources/deployments', 'network'), '2025-04-01').outputs.outboundIp.value, reference(resourceId('Microsoft.Network/publicIPAddresses', variables('outboundIpName')), '2024-05-01').ipAddress)]",
    );
  });

  it('keeps the environment on the apps subnet with only the Consumption profile', () => {
    const [environment] = of(template('containerapps'), 'Microsoft.App/managedEnvironments');

    expect(environment?.properties.vnetConfiguration).toEqual({
      infrastructureSubnetId: "[parameters('appsSubnetId')]",
      internal: false,
    });
    expect(environment?.properties.workloadProfiles).toEqual([
      { name: 'Consumption', workloadProfileType: 'Consumption' },
    ]);
  });
});
