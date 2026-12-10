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

interface Module {
  name: string;
  properties: {
    parameters: Record<string, { value: unknown }>;
    template: {
      resources: Record<
        string,
        { type: string; name: string; condition?: unknown; properties: unknown }
      >;
    };
  };
}

describe.skipIf(!hasAz && !process.env.CI)('TLS to the platform database', () => {
  let modules: Module[] | undefined;
  beforeAll(() => {
    modules = (
      JSON.parse(
        execFileSync(
          'az',
          ['bicep', 'build', '--file', join(root, 'infra/main.bicep'), '--stdout'],
          {
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
          },
        ),
      ) as { resources: Module[] }
    ).resources;
  }, 120_000);
  const postgres = (name: string) => {
    const found = modules?.find((m) => m.name === name);
    if (!found) throw new Error(`no ${name} module in the template`);
    return found;
  };

  it('the platform server accepts TLS 1.3 only', () => {
    expect(postgres('postgres').properties.parameters.sslMinProtocolVersion).toEqual({
      value: 'TLSv1.3',
    });
    const setting = Object.values(postgres('postgres').properties.template.resources).find(
      (r) =>
        r.type === 'Microsoft.DBforPostgreSQL/flexibleServers/configurations' &&
        r.name.includes('ssl_min_protocol_version'),
    );
    expect(setting?.condition).toBe("[not(empty(parameters('sslMinProtocolVersion')))]");
    expect(JSON.stringify(setting?.properties)).toContain("parameters('sslMinProtocolVersion')");
  });

  it("the knowledge server keeps Azure's default", () => {
    expect(postgres('knowledge-postgres').properties.parameters).not.toHaveProperty(
      'sslMinProtocolVersion',
    );
  });
});
