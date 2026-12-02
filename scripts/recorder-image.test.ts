import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const listed = () =>
  read('docker/recorder-files')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const covered = (path: string) =>
  listed().some((entry) => path === entry || path.startsWith(`${entry}/`));

const withoutTypeImports = (source: string) =>
  source
    .replace(/import\s+type\s*\{[^}]*\}\s*from\s*'[^']+';?/g, '')
    .replace(/import\s+type\s+\w+\s+from\s*'[^']+';?/g, '');

const packageOf = (specifier: string) =>
  specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];

const recorderReads = () => {
  const files = new Set<string>();
  const packages = new Set<string>();
  const paths = new Set<string>(['scripts/smoke/plan.json']);
  const queue = ['scripts/demo.ts', 'scripts/demo-apps.ts'];
  while (queue.length) {
    const file = queue.pop() as string;
    if (files.has(file)) continue;
    files.add(file);
    const source = withoutTypeImports(read(file));
    for (const [, specifier = ''] of source.matchAll(/from\s*'([^']+)'/g)) {
      if (specifier.startsWith('node:')) continue;
      if (specifier.startsWith('.')) queue.push(normalize(join(dirname(file), specifier)));
      else packages.add(packageOf(specifier) ?? specifier);
    }
    for (const [, target = ''] of source.matchAll(
      /new URL\('(\.\.?\/[^'$]+)', import\.meta\.url\)/g,
    ))
      paths.add(relative(root, join(root, dirname(file), target)).replace(/\/$/, ''));
  }
  return { files: [...files], packages: [...packages], paths: [...paths] };
};

const recorderStage = () =>
  read('Dockerfile').split('FROM ${NODE_IMAGE} AS recorder\n')[1]?.split('\nFROM ')[0] ?? '';

const appsStage = () =>
  read('Dockerfile').split('FROM build AS recorder-apps\n')[1]?.split('\nFROM ')[0] ?? '';

const exampleAppsProblem = (dockerfile: { apps: string; recorder: string }) => {
  for (const app of ['portal', 'console'])
    if (!dockerfile.apps.includes(`apps/$app`) || !dockerfile.apps.includes(app))
      return `the recorder-apps stage does not build the ${app}`;
  if (!/VITE_API=mock npx vite build/.test(dockerfile.apps))
    return 'the recorder-apps stage does not build the apps in mock mode';
  if (!dockerfile.recorder.includes('COPY --from=recorder-apps'))
    return 'the recorder image does not copy the mock apps';
  for (const name of ['DEMO_EXAMPLE_APPS', 'DEMO_EXAMPLE_PORTAL_URL', 'DEMO_EXAMPLE_CONSOLE_URL'])
    if (!dockerfile.recorder.includes(`${name}=`)) return `the recorder image does not set ${name}`;
  const cmd = /^CMD .*$/m.exec(dockerfile.recorder)?.[0] ?? '';
  const serve = cmd.indexOf('demo-apps.ts serve &');
  const ready = cmd.indexOf('demo-apps.ts ready');
  if (serve < 0 || ready < serve || cmd.indexOf('recording --queued') < ready)
    return 'the recorder does not start the mock apps before it records';
  return undefined;
};

describe('the recorder image', () => {
  it('carries the portal and console in mock mode and serves them before recording', () => {
    const dockerfile = { apps: appsStage(), recorder: recorderStage() };

    const problem = exampleAppsProblem(dockerfile);

    expect(problem).toBeUndefined();
  });

  it('finds the image without the mock apps', () => {
    const dockerfile = { apps: appsStage(), recorder: recorderStage() };
    const without = (part: 'apps' | 'recorder', text: string, instead = '') => ({
      ...dockerfile,
      [part]: dockerfile[part].replace(text, instead),
    });

    expect(exampleAppsProblem({ ...dockerfile, apps: '' })).toMatch(/does not build the portal/);
    expect(exampleAppsProblem(without('apps', 'VITE_API=mock '))).toMatch(/mock mode/);
    expect(exampleAppsProblem(without('recorder', 'COPY --from=recorder-apps'))).toMatch(
      /does not copy/,
    );
    expect(exampleAppsProblem(without('recorder', 'DEMO_EXAMPLE_PORTAL_URL='))).toMatch(
      /DEMO_EXAMPLE_PORTAL_URL/,
    );
    expect(exampleAppsProblem(without('recorder', 'node scripts/demo-apps.ts ready || '))).toMatch(
      /before it records/,
    );
  });

  it('ships every file the recorder imports or reads, and every package it imports', () => {
    const { files, packages, paths } = recorderReads();
    const missing = [
      ...files.filter((f) => !covered(f)),
      ...paths.filter((p) => !covered(p)),
      ...packages.map((p) => `node_modules/${p}`).filter((p) => !covered(p)),
    ];

    expect(missing).toEqual([]);
    expect(files.length).toBeGreaterThan(10);
    expect(listed()).toEqual(
      expect.arrayContaining(['package.json', 'packages/contracts/package.json']),
    );
  });

  it('lists only paths that exist, and no test file', () => {
    expect(
      listed().filter((p) => !p.startsWith('node_modules/') && !existsSync(join(root, p))),
    ).toEqual([]);
    expect(listed().filter((p) => p.endsWith('.test.ts'))).toEqual([]);
  });

  it('records the queue with Chrome and ffmpeg as the node user, voicing first and storing voice samples before recording', () => {
    const stage =
      read('Dockerfile').split('FROM ${NODE_IMAGE} AS recorder')[1]?.split('\nFROM ')[0] ?? '';

    expect(read('Dockerfile')).toContain('$(cat docker/recorder-files)');
    expect(stage).toContain('ffmpeg');
    expect(stage).toContain('agent-browser@0.42.0');
    expect(stage).toContain('USER node');
    expect(stage).toContain(
      'CMD ["sh", "-c", "node scripts/demo-apps.ts serve & { node scripts/demo-apps.ts ready || echo \'The example data apps did not start\'; }; node scripts/demo.ts queued && { node scripts/demo.ts voice --queued || true; node scripts/demo.ts samples || true; exec node scripts/demo.ts recording --queued; }"]',
    );
  });
});
