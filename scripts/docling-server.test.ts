import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// The Docling server (ADR 0042, issue 476): its image, the workflows that build and deploy it, and the template.

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

interface Step {
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}
interface Workflow {
  jobs: Record<string, { uses?: string; outputs?: Record<string, string>; steps?: Step[] }>;
}
const workflow = (name: string) => parse(read(`.github/workflows/${name}`)) as Workflow;
const pinsOf = (path: string): string[] => {
  const entries = read(path)
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .join('\n')
    .split(/(?<!\\)\n/);
  const malformed = entries.filter(
    (e) => !/^[\w.-]+==[\w.+-]+(?: \\\n {4}--hash=sha256:[0-9a-f]{64})+$/.test(e),
  );
  if (malformed.length > 0) throw new Error(`${path}: not pinned with hashes: ${malformed[0]}`);
  return entries.map((e) => e.split(' ')[0] ?? '');
};

describe('the Docling server image', () => {
  it("runs the Docling, Tesseract, Python and torch versions of the parser benchmark's winner", () => {
    const dockerfile = read('docker/docling/Dockerfile');
    const winner = JSON.parse(
      read(
        'benchmarks/ingestion/blocks/results/azure-D32as_v6-swedencentral-run2/docling-tess/meta.json',
      ),
    ) as {
      version: string;
      docling_core: string;
      docling_ibm_models: string;
      tesseract: string;
      torch: string;
      machine: { python: string };
    };
    expect(dockerfile).toMatch(
      /^FROM --platform=linux\/amd64 python:[\d.]+-slim-trixie@sha256:[0-9a-f]{64}$/m,
    );
    const python = winner.machine.python.split('.').slice(0, 2).join('.');
    expect(dockerfile).toContain(`python:${python}-slim-trixie@`);
    expect(dockerfile).toContain(`grep -qx '${winner.tesseract}'`);
    expect(pinsOf('docker/docling/requirements-torch.txt')).toContain(
      `torch==${winner.torch.split('+')[0]}+cpu`,
    );
    const locked = pinsOf('docker/docling/requirements.txt');
    for (const pin of [
      `docling==${winner.version}`,
      `docling-slim==${winner.version}`,
      `docling-core==${winner.docling_core}`,
      `docling-ibm-models==${winner.docling_ibm_models}`,
    ])
      expect(locked, pin).toContain(pin);
  });

  it('installs every Python package at the version and hash in its lock files', () => {
    const dockerfile = read('docker/docling/Dockerfile');
    expect(dockerfile).toMatch(
      /^RUN pip install --require-hashes --no-deps --index-url https:\/\/download\.pytorch\.org\/whl\/cpu -r \/tmp\/requirements-torch\.txt$/m,
    );
    expect(dockerfile).toMatch(
      /^RUN pip install --require-hashes --no-deps -r \/tmp\/requirements\.txt && pip check/m,
    );
    expect(dockerfile.match(/pip install/g)).toHaveLength(2);
    expect(pinsOf('docker/docling/requirements.txt').length).toBeGreaterThan(100);
    expect(pinsOf('docker/docling/requirements.txt').some((p) => /^setuptools==/.test(p))).toBe(
      true,
    );
    expect(pinsOf('docker/docling/requirements-torch.txt')).toEqual([
      'torch==2.15.0+cpu',
      'torchvision==0.29.2+cpu',
    ]);
  });

  it('lets requests use only Tesseract, with Norwegian when they name no OCR', () => {
    const dockerfile = read('docker/docling/Dockerfile');
    expect(dockerfile).not.toContain('DOCLING_SERVE_DEFAULT_OCR_PRESET');
    expect(dockerfile).toContain(`DOCLING_SERVE_ALLOWED_OCR_PRESETS='["tesseract"]'`);
    expect(dockerfile).toContain(
      `DOCLING_SERVE_CUSTOM_OCR_PRESETS='{"auto": {"kind": "tesseract", "lang": ["nor"]}}'`,
    );
  });

  it('has Tesseract data for Norwegian and English', () => {
    expect(read('docker/docling/Dockerfile')).toContain(
      'tesseract --list-langs 2>&1 | grep -qx nor && tesseract --list-langs 2>&1 | grep -qx eng',
    );
  });
});

describe('the deploy and infra workflows', () => {
  const deploy = workflow('deploy.yml');

  it('builds the Docling image when docker/docling changes, and at least weekly', () => {
    const images = workflow('images.yml');
    const steps = images.jobs.build?.steps ?? [];
    const build = steps.find((s) => s.id === 'docling');
    expect(build?.uses).toMatch(/^useblacksmith\/build-push-action@[0-9a-f]{40}$/);
    expect(build?.with?.context).toBe('docker/docling');
    expect(build?.with?.outputs).toContain('push=true');
    expect(build?.if).toBe("steps.have.outputs.docling == ''");
    expect(build?.with?.tags).toContain(':${{ steps.have.outputs.docling_tag }}');
    expect(steps.find((s) => s.id === 'have')?.run).toContain(
      'docling_tag="tree-$(git rev-parse HEAD:docker/docling)-$(date -u +%G-W%V)"',
    );
  });

  it('deploys the Docling image by digest', () => {
    expect(workflow('images.yml').jobs.build?.outputs?.docling).toBe(
      '${{ steps.image.outputs.docling }}',
    );
    expect(deploy.jobs.build?.uses).toBe('./.github/workflows/images.yml');
    const step = deploy.jobs['deploy-test']?.steps?.find((s) => s.id === 'deploy');
    expect(step?.run).toMatch(/doclingImage="\$\{\{ needs\.build\.outputs\.docling \}\}"/);
  });

  it('keeps the running Docling image when infra runs alone', () => {
    const steps = workflow('infra.yml').jobs.apply?.steps ?? [];
    const current = steps.find((s) => s.id === 'current');
    expect(current?.run).toContain('echo "docling=$(image_of docling)"');
    expect(
      steps.some((s) => s.run?.includes('doclingImage="${{ steps.current.outputs.docling }}"')),
    ).toBe(true);
  });
});

// The template is checked as Azure gets it: `az bicep build`. GitHub's runners have the Azure CLI; a machine
// without it skips these tests, CI never does.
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
    configuration?: Record<string, unknown>;
    template?: Record<string, unknown>;
  };
}

interface Template {
  variables: Record<string, unknown>;
  resources: Resource[];
}

describe.skipIf(!hasAz && !process.env.CI)('the Docling server in the template', () => {
  let built: Template | undefined;
  // `az bicep build` takes several seconds, so once, outside any test's timeout
  beforeAll(() => {
    built = (
      JSON.parse(
        execFileSync(
          'az',
          ['bicep', 'build', '--file', join(root, 'infra/main.bicep'), '--stdout'],
          {
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
          },
        ),
      ) as { resources: Resource[] }
    ).resources.find((r) => r.name === 'containerapps')?.properties.template as Template;
  }, 120_000);
  const template = (): Template => {
    if (!built) throw new Error('the template did not build');
    return built;
  };
  const app = (suffix: string): Resource => {
    const found = template().resources.find(
      (r) => r.type === 'Microsoft.App/containerApps' && r.name.includes(`'{0}-${suffix}'`),
    );
    if (!found) throw new Error(`no container app ${suffix} in the template`);
    return found;
  };
  const docling = () => app('docling');
  // The worker's Docling settings, from the variable its env takes them from.
  const workerDocling = () => {
    expect(JSON.stringify(app('worker').properties.template)).toContain("variables('doclingEnv')");
    const { doclingEnv, doclingUrl } = template().variables;
    return { env: JSON.stringify(doclingEnv), url: doclingUrl };
  };
  const env = () => JSON.stringify(docling().properties.template);

  it('gives the Docling key to the worker and the Docling server only', () => {
    const holders = template()
      .resources.filter((r) =>
        /doclingKeySecret|docling-api-key|DOCLING_API_KEY|DOCLING_SERVE_API_KEY/.test(
          JSON.stringify(r),
        ),
      )
      .map((r) => r.name)
      .sort();
    expect(holders).toEqual([docling().name, app('worker').name].sort());
    // secrets and secretEnv go to the API and the worker alike
    const loops = template().variables.copy as { name: string }[];
    const shared = loops.filter((c) => ['secrets', 'secretEnv'].includes(c.name));
    expect(shared).toHaveLength(2);
    expect(JSON.stringify(shared)).not.toContain('docling');
    expect(workerDocling().env).toContain('"DOCLING_API_KEY"');
    expect(env()).toContain(
      `{"name":"DOCLING_SERVE_API_KEY","secretRef":"[variables('doclingKeySecret').name]"}`,
    );
    expect(read('infra/env/test.bicepparam')).not.toContain('docling-api-key');
  });

  it('the template keeps 2 Docling replicas from ingestion for uploads', () => {
    const { env: worker } = workerDocling();
    // One conversion a replica: ingestion takes all but 2, which files sent with a question use (ADR 0077).
    expect(worker).toContain(
      `{"name":"KNOWLEDGE_CONVERT_CONCURRENCY","value":"[string(sub(parameters('doclingMaxReplicas'), variables('uploadDoclingReplicas')))]"}`,
    );
    expect(worker).toContain(
      `{"name":"UPLOAD_CONVERT_CONCURRENCY","value":"[string(variables('uploadDoclingReplicas'))]"}`,
    );
    expect(template().variables.uploadDoclingReplicas).toBe(2);
  });

  it('reaches the Docling server only by internal TCP ingress, scaling from zero on open connections', () => {
    const { ingress } = docling().properties.configuration as { ingress: Record<string, unknown> };
    expect(ingress).toMatchObject({
      external: false,
      transport: 'tcp',
      targetPort: 5001,
      exposedPort: 5001,
    });
    const { scale } = docling().properties.template as {
      scale: { minReplicas: number; rules: { tcp?: { metadata: Record<string, string> } }[] };
    };
    expect(scale.minReplicas).toBe(0);
    expect(scale.rules).toContainEqual({
      name: 'connections',
      tcp: { metadata: { concurrentConnections: '1' } },
    });
  });

  it('Docling keeps one replica warm on weekdays 07-17 Oslo time and none outside them, in every environment', () => {
    const { scale } = docling().properties.template as {
      scale: { minReplicas: number; rules: Record<string, unknown>[] };
    };
    // A file sent with a question in working hours finds Docling up, not 70 s from zero (#1316).
    expect(scale.rules).toContainEqual({
      name: 'working-hours',
      custom: {
        type: 'cron',
        metadata: {
          timezone: 'Europe/Oslo',
          start: '0 7 * * 1-5',
          end: '0 17 * * 1-5',
          desiredReplicas: '1',
        },
      },
    });
    // Outside those hours none waits: the rule is in the module, not a parameter an environment sets.
    expect(scale.minReplicas).toBe(0);
    expect(JSON.stringify(scale.rules)).not.toContain('parameters(');
  });

  it("Docling's start-up and readiness probes run every 2 s within the same 300 s budget", () => {
    const [container] = (
      docling().properties.template as {
        containers: {
          probes: { type: string; periodSeconds: number; failureThreshold?: number }[];
        }[];
      }
    ).containers;
    const probe = (type: string) => container?.probes.find((p) => p.type === type);
    // A replica that is ready is used within 2 s, not up to 10 (#1316).
    expect(probe('Startup')).toMatchObject({ periodSeconds: 2, failureThreshold: 150 });
    expect(probe('Readiness')).toMatchObject({ periodSeconds: 2 });
    const startup = probe('Startup');
    expect((startup?.periodSeconds ?? 0) * (startup?.failureThreshold ?? 0)).toBe(300);
  });

  it("Docling's readiness probe still allows 30 s of failed checks before a replica is taken out", () => {
    const [container] = (
      docling().properties.template as {
        containers: {
          probes: { type: string; periodSeconds: number; failureThreshold?: number }[];
        }[];
      }
    ).containers;
    const readiness = container?.probes.find((p) => p.type === 'Readiness');
    // A replica busy converting answers /ready slowly: checks every 2 s must not take it out sooner
    // than the 10 s checks did, three failures in a row (#1316).
    expect((readiness?.periodSeconds ?? 0) * (readiness?.failureThreshold ?? 3)).toBe(30);
  });

  it("sets DOCLING_URL on the worker to the Docling app's name, which reaches its TCP ingress", () => {
    const { env: worker, url } = workerDocling();
    // The internal FQDN goes to the environment's HTTP ingress, which has nothing on 5001 (issue 867).
    expect(worker).toContain(`{"name":"DOCLING_URL","value":"[variables('doclingUrl')]"}`);
    expect(url).toBe("[format('http://{0}-docling:5001', parameters('name'))]");
    expect(read('infra/modules/containerapps.bicep')).toContain(`name: '\${name}-docling'`);
    // No switch: the template itself gives the environment the server.
    expect(read('infra/env/test.bicepparam')).not.toMatch(/docling/i);
    // Only the deploy's candidate step leaves it out, so it keeps the image and settings it runs (issue 947).
    expect(docling().condition).toBe("[not(parameters('candidate'))]");
  });

  it("turns off the Docling server's docs, version, capabilities and metrics routes and logs at WARNING", () => {
    for (const [name, value] of [
      ['DOCLING_SERVE_ENABLE_API_DOCS', 'false'],
      ['DOCLING_SERVE_SHOW_VERSION_INFO', 'false'],
      ['DOCLING_SERVE_ENABLE_CAPABILITIES_ENDPOINT', 'false'],
      ['DOCLING_SERVE_OTEL_ENABLE_METRICS', 'false'],
      ['DOCLING_SERVE_OTEL_ENABLE_PROMETHEUS', 'false'],
      ['DOCLING_SERVE_ENABLE_UI', 'false'],
      ['DOCLING_SERVE_LOG_LEVEL', 'WARNING'],
    ])
      expect(env(), name).toContain(`{"name":"${name}","value":"${value}"}`);
  });

  it('keeps no Docling result past its fetch and mounts no volume', () => {
    for (const [name, value] of [
      ['DOCLING_SERVE_SINGLE_USE_RESULTS', 'true'],
      ['DOCLING_SERVE_RESULT_REMOVAL_DELAY', '1'],
    ])
      expect(env(), name).toContain(`{"name":"${name}","value":"${value}"}`);
    expect(env()).not.toMatch(/"volumes"|"volumeMounts"/);
  });

  it('holds at most 4 pages between the steps of a Docling conversion', () => {
    // At 100, the default, a 248-page Kudos file peaked at 11.0 GiB locally and killed 8 GiB replicas; at 4, 4.75 GiB (issue 922).
    expect(env()).toContain('{"name":"DOCLING_SERVE_QUEUE_MAX_SIZE","value":"4"}');
  });

  it('lets the Docling server use the platform identity only to pull its image and read its key', () => {
    const { identitySettings } = docling().properties.configuration as {
      identitySettings?: { identity: string; lifecycle: string }[];
    };
    expect(identitySettings).toEqual([
      { identity: "[parameters('identityId')]", lifecycle: 'None' },
    ]);
  });

  it('gives a Docling conversion ten minutes to finish when its replica is stopped', () => {
    const { terminationGracePeriodSeconds } = docling().properties.template as {
      terminationGracePeriodSeconds?: number;
    };
    expect(terminationGracePeriodSeconds).toBe(600);
  });

  it('the template gives the Docling server a 6-hour wait and 24 replicas, one conversion each', () => {
    // The worker's client waits a minute longer and asks Docling to stop after 5 h 50 min (issue 477).
    expect(env()).toContain('{"name":"DOCLING_SERVE_MAX_SYNC_WAIT","value":"21600"}');
    // One conversion a replica: ingestion and uploads together as many at once as the server has replicas.
    expect(workerDocling().env).toContain("parameters('doclingMaxReplicas')");
    expect(read('infra/modules/containerapps.bicep')).toMatch(/param doclingMaxReplicas int = 24/);
  });
});
