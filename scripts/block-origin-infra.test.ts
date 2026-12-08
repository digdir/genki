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
  properties: Record<string, unknown> & {
    parameters?: Record<string, { value: unknown }>;
    template?: {
      resources: Resource[];
      variables?: Record<string, unknown>;
      outputs?: Record<string, { value: unknown }>;
    };
  };
}

const blockVariables = ['BLOCK_ORIGIN_HOSTNAME', 'BLOCK_ORIGIN_STAGE', 'BLOCK_ORIGIN_DNS_ZONE'];

const paramValues = (env: Record<string, string> = {}) => {
  const out = execFileSync(
    'az',
    ['bicep', 'build-params', '--file', join(root, 'infra/env/test.bicepparam'), '--stdout'],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        PG_ADMIN_GROUP_OBJECT_ID: '00000000-0000-0000-0000-000000000000',
        PG_ADMIN_GROUP_NAME: 'x',
        ANSATTPORTEN_ISSUER: '',
        ALTINN_PDP_URL: '',
        ...Object.fromEntries(blockVariables.map((name) => [name, ''])),
        ...env,
      },
    },
  );
  const built = JSON.parse(out.slice(out.indexOf('{'))) as { parametersJson: string };
  return (JSON.parse(built.parametersJson) as { parameters: Record<string, { value: unknown }> })
    .parameters;
};

const bicepTimeout = { timeout: 60_000 };

describe.skipIf(!hasAz && !process.env.CI)('the block origin in the template', bicepTimeout, () => {
  let built: { resources: Resource[]; variables: Record<string, unknown>; outputs: object };

  beforeAll(() => {
    built = JSON.parse(
      execFileSync('az', ['bicep', 'build', '--file', join(root, 'infra/main.bicep'), '--stdout'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      }),
    ) as typeof built;
  });

  const module = (name: string) => {
    const found = built.resources.find((r) => r.name === name);
    if (!found) throw new Error(`no module ${name}`);
    return found;
  };
  const apps = () => {
    const template = module('containerapps').properties.template;
    if (!template) throw new Error('no containerapps template');
    return template;
  };
  const appsVariable = (name: string) => JSON.stringify(apps().variables?.[name]);
  const containerApp = (suffix: string) => {
    const found = apps().resources.find(
      (r) => r.type === 'Microsoft.App/containerApps' && r.name.includes(`'{0}-${suffix}'`),
    );
    if (!found) throw new Error(`no container app ${suffix}`);
    return found;
  };

  it('keeps code blocks off in test until BLOCK_ORIGIN_HOSTNAME is set', () => {
    const values = paramValues();
    expect(values.blockOriginHostname?.value).toBe('');
    expect(values.blockOriginStage?.value).toBe('none');

    const set = paramValues({
      BLOCK_ORIGIN_HOSTNAME: 'test.blokker.example',
      BLOCK_ORIGIN_STAGE: 'certificates',
      BLOCK_ORIGIN_DNS_ZONE: 'blokker.example',
    });
    expect(set.blockOriginHostname?.value).toBe('test.blokker.example');
    expect(set.blockOriginStage?.value).toBe('certificates');
    expect(set.blockOriginDnsZone?.value).toBe('blokker.example');
  });

  it("refuses a block origin on digdir.cloud, genki's zones, Azure's app domain or under a hosted hostname, before Azure sees it", () => {
    const taken = JSON.stringify(built.variables.blockTaken);
    for (const part of [
      "'digdir.cloud'",
      "'azurecontainerapps.io'",
      "parameters('dnsZoneName')",
      "parameters('previousDnsZoneName')",
      "variables('allServedNames')",
    ])
      expect(taken, part).toContain(part);
    expect(taken).toContain("endsWith(variables('blockHost'), format('.{0}'");
    const name = JSON.stringify(built.variables.blockOriginName);
    expect(name).toContain('must be on a site of its own');
    expect(name).toContain('not its apex');
  });

  it('binds the block hostname on the API app alone, and with a certificate only at the certificates stage', () => {
    expect(JSON.stringify(containerApp('api').properties)).toContain(
      "concat(variables('customDomains').api, variables('blockDomains'))",
    );
    for (const other of ['worker', 'docling'])
      expect(JSON.stringify(containerApp(other).properties), other).not.toContain('blockDomains');
    expect(appsVariable('webApps')).not.toContain('blockDomains');
    const certificate = apps().resources.find(
      (r) =>
        r.type === 'Microsoft.App/managedEnvironments/managedCertificates' &&
        r.name.includes('blockCertificateName'),
    );
    expect(certificate?.condition).toBe("[variables('blockCertified')]");
    expect(appsVariable('blockCertified')).toContain(
      "equals(parameters('blockOriginStage'), 'certificates')",
    );
    expect(appsVariable('blockDomains')).toContain(
      "if(variables('blockCertified'), 'SniEnabled', 'Disabled')",
    );
  });

  it('turns code blocks on in the API, the portal and the assistant host only once the name has its certificate', () => {
    expect(appsVariable('blockOrigin')).toBe(
      JSON.stringify(
        "[if(variables('blockCertified'), format('https://{0}', parameters('blockOriginHostname')), '')]",
      ),
    );
    const apiEnv = JSON.stringify(containerApp('api').properties);
    expect(apiEnv).toContain(
      "if(variables('blockCertified'), createArray(createObject('name', 'GENAI_BLOCK_ORIGIN', 'value', variables('blockOrigin'))",
    );
    expect(appsVariable('webApps')).toContain(
      JSON.stringify({ app: 'portal', env: { GENAI_BLOCK_ORIGIN: "[variables('blockOrigin')]" } }),
    );
    expect(appsVariable('webApps').match(/GENAI_BLOCK_ORIGIN/g)).toHaveLength(1);
    expect(JSON.stringify(containerApp('worker').properties)).not.toContain('GENAI_BLOCK');
    expect(JSON.stringify(module('assistant-host').properties.parameters?.blockOrigin)).toBe(
      JSON.stringify({ value: "[variables('blockOrigin')]" }),
    );
    expect(JSON.stringify(built.variables.blockOrigin)).toContain(
      "equals(parameters('blockOriginStage'), 'certificates')",
    );
  });

  it('lets the portal frame a block, on its own name or its generated one', () => {
    const apiEnv = JSON.stringify(containerApp('api').properties);
    expect(apiEnv).toContain("'GENAI_BLOCK_FRAME_ANCESTORS'");
    expect(apiEnv).toContain("format('https://{0}', variables('liveHostnames').portal)");
    expect(apiEnv).toContain("format('https://{0}-portal.{1}'");
  });

  it("writes the CNAME and asuid TXT in the block origin's own zone, pointing at the API app", () => {
    const dns = module('block-origin-dns');
    expect(dns.condition).toContain("variables('blockZone')");
    const params = JSON.stringify(dns.properties.parameters);
    expect(params).toContain("variables('blockZone')");
    expect(params).toContain(
      "reference(resourceId('Microsoft.Resources/deployments', 'containerapps')",
    );
    expect(params).toContain('outputs.fqdn.value');
    expect(params).toContain('outputs.verificationId.value');
  });
});

describe('the block origin variables in the workflows', () => {
  it('passes every block origin variable to each job that builds the test parameters', () => {
    for (const file of ['deploy.yml', 'infra.yml']) {
      const text = readFileSync(join(root, '.github/workflows', file), 'utf8');
      const jobs = text.match(/HOSTNAMES_STAGE: \$\{\{ vars\.HOSTNAMES_STAGE \}\}/g) ?? [];
      for (const name of blockVariables)
        expect(
          text.match(new RegExp(`${name}: \\$\\{\\{ vars\\.${name} \\}\\}`, 'g')),
          `${file} ${name}`,
        ).toHaveLength(jobs.length);
    }
  });
});
