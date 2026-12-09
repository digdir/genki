import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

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

const settings = {
  ANSATTPORTEN_SIGNING_ALGORITHMS: 'ansattportenSigningAlgorithms',
  ANSATTPORTEN_RETIRE_CLASSICAL_SIGNATURES: 'ansattportenRetireClassicalSignatures',
  MASKINPORTEN_SIGNING_ALGORITHMS: 'maskinportenSigningAlgorithms',
  MASKINPORTEN_RETIRE_CLASSICAL_SIGNATURES: 'maskinportenRetireClassicalSignatures',
  GENAI_HOSTNAME_BINDER_SIGNING_ALGORITHMS: 'hostnameBinderSigningAlgorithms',
  GENAI_HOSTNAME_BINDER_RETIRE_CLASSICAL_SIGNATURES: 'hostnameBinderRetireClassicalSignatures',
  GENAI_DEMO_RECORDER_SIGNING_ALGORITHMS: 'demoRecorderSigningAlgorithms',
  GENAI_DEMO_RECORDER_RETIRE_CLASSICAL_SIGNATURES: 'demoRecorderRetireClassicalSignatures',
} as const;
const names = Object.keys(settings) as (keyof typeof settings)[];
const unset = Object.fromEntries(names.map((name) => [name, '']));

const bicep = (args: string[], env: Record<string, string> = {}) =>
  execFileSync('az', ['bicep', ...args, '--stdout'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      PG_ADMIN_GROUP_OBJECT_ID: 'group',
      PG_ADMIN_GROUP_NAME: 'group',
      ...unset,
      ...env,
    },
  });

const testParameters = (env: Record<string, string> = {}) => {
  const out = bicep(['build-params', '--file', join(root, 'infra/env/test.bicepparam')], env);
  const built = JSON.parse(out.slice(out.indexOf('{'))) as { parametersJson: string };
  const { parameters } = JSON.parse(built.parametersJson) as {
    parameters: Record<string, { value: unknown }>;
  };
  return Object.fromEntries(Object.entries(parameters).map(([k, v]) => [k, v.value]));
};

interface Template {
  parameters: Record<string, { defaultValue?: unknown; allowedValues?: unknown[] }>;
  resources: {
    name: string;
    properties: {
      parameters: Record<string, { value: unknown }>;
      template?: { variables: Record<string, string> };
    };
  }[];
}

describe.skipIf(!hasAz && !process.env.CI)('signature algorithm settings in the template', () => {
  let template: Template;
  let identityEnv: Record<string, string> = {};
  let off: Record<string, unknown> = {};
  let on: Record<string, unknown> = {};
  beforeAll(() => {
    template = JSON.parse(bicep(['build', '--file', join(root, 'infra/main.bicep')])) as Template;
    identityEnv = template.resources.find((r) => r.name === 'containerapps')?.properties.parameters
      .identityEnv?.value as Record<string, string>;
    off = testParameters();
    on = testParameters({
      ANSATTPORTEN_SIGNING_ALGORITHMS: 'ML-DSA-65',
      ANSATTPORTEN_RETIRE_CLASSICAL_SIGNATURES: 'true',
      MASKINPORTEN_SIGNING_ALGORITHMS: 'RS256,ML-DSA-87',
      MASKINPORTEN_RETIRE_CLASSICAL_SIGNATURES: 'false',
    });
  }, 180_000);

  it('defaults every setting to empty, so the API keeps its own default', () => {
    for (const parameter of Object.values(settings))
      expect(template.parameters[parameter]?.defaultValue).toBe('');
    for (const parameter of Object.values(settings)) expect(off[parameter]).toBe('');
  });

  it('accepts only true, false or empty for retiring classical signatures', () => {
    for (const parameter of Object.values(settings).filter((p) => p.includes('Retire')))
      expect(template.parameters[parameter]?.allowedValues).toEqual(['', 'true', 'false']);
  });

  it('reads each setting on genki-test from the environment variable of the same name', () => {
    expect(on).toMatchObject({
      ansattportenSigningAlgorithms: 'ML-DSA-65',
      ansattportenRetireClassicalSignatures: 'true',
      maskinportenSigningAlgorithms: 'RS256,ML-DSA-87',
      maskinportenRetireClassicalSignatures: 'false',
    });
  });

  it('passes each setting to the API under its own name, and the binder and recorder ones only while those are on', () => {
    expect(identityEnv).toMatchObject({
      ANSATTPORTEN_SIGNING_ALGORITHMS: "[parameters('ansattportenSigningAlgorithms')]",
      ANSATTPORTEN_RETIRE_CLASSICAL_SIGNATURES:
        "[parameters('ansattportenRetireClassicalSignatures')]",
      MASKINPORTEN_SIGNING_ALGORITHMS: "[parameters('maskinportenSigningAlgorithms')]",
      MASKINPORTEN_RETIRE_CLASSICAL_SIGNATURES:
        "[parameters('maskinportenRetireClassicalSignatures')]",
      GENAI_HOSTNAME_BINDER_SIGNING_ALGORITHMS:
        "[if(variables('binderOn'), parameters('hostnameBinderSigningAlgorithms'), '')]",
      GENAI_HOSTNAME_BINDER_RETIRE_CLASSICAL_SIGNATURES:
        "[if(variables('binderOn'), parameters('hostnameBinderRetireClassicalSignatures'), '')]",
      GENAI_DEMO_RECORDER_SIGNING_ALGORITHMS:
        "[if(variables('recorderJobOn'), parameters('demoRecorderSigningAlgorithms'), '')]",
      GENAI_DEMO_RECORDER_RETIRE_CLASSICAL_SIGNATURES:
        "[if(variables('recorderJobOn'), parameters('demoRecorderRetireClassicalSignatures'), '')]",
    });
  });

  it('leaves an empty setting out of the API settings', () => {
    const apps = template.resources.find((r) => r.name === 'containerapps');
    expect(apps?.properties.template?.variables.identityPlainEnv).toContain(
      "lambda('pair', not(empty(lambdaVariables('pair').value)))",
    );
  });
});

describe("the workflows that deploy genki-test's template", () => {
  const envBlocks = (file: string) => {
    const workflow = parse(read(`.github/workflows/${file}`)) as {
      jobs: Record<
        string,
        { env?: Record<string, string>; steps?: { env?: Record<string, string>; run?: string }[] }
      >;
    };
    return Object.values(workflow.jobs).flatMap((job) => [
      ...(job.env && job.steps?.some((s) => s.run?.includes('bicepparam')) ? [job.env] : []),
      ...(job.steps ?? [])
        .filter((s) => s.run?.includes('test.bicepparam') && s.env?.PG_ADMIN_GROUP_NAME)
        .map((s) => s.env as Record<string, string>),
    ]);
  };

  it.each(['deploy.yml', 'infra.yml'])(
    '%s passes the signature algorithm variables to the template',
    (file) => {
      const blocks = envBlocks(file).filter((env) => env.MASKINPORTEN_ISSUER);
      expect(blocks.length).toBeGreaterThan(0);
      for (const env of blocks)
        for (const name of names) expect(env[name]).toBe(`\${{ vars.${name} }}`);
    },
  );
});
