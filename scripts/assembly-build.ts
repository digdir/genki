import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = join(import.meta.dirname, '..');

export const assemblyMaxBytes = 8 * 1024 * 1024;

export const defaultAssemblyDir = join(repo, 'apps', 'api', 'dist', 'assembly');

export const manifestName = 'assembly.json';

export interface AssemblyManifest {
  script: string;
  styles: string[];
}

export const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export const fileName = (bytes: Uint8Array, ext: 'js' | 'css') => `${sha256Hex(bytes)}.${ext}`;

const urlRef = /url\(\s*(['"]?)([^'")]*)/gi;

export const cssProblems = (css: string): string[] => [
  ...[...css.matchAll(urlRef)]
    .filter((m) => !/^data:/i.test((m[2] ?? '').trim()))
    .map((m) => `refers to another file: ${m[0]}`),
  ...(/@import\b/i.test(css) ? ['imports another stylesheet'] : []),
];

const staticImport = /(?:^|[;}\n])\s*(?:import|export)\s*(?:[\w$*{][^;'"]*?from\s*)?["']/;
const dynamicImport = /\bimport\s*\(/;

export const scriptProblems = (js: string): string[] => [
  ...(staticImport.test(js) ? ['imports a module at run time'] : []),
  ...(dynamicImport.test(js) ? ['imports a chunk at run time'] : []),
];

export const sizeProblems = (bytes: Uint8Array, name: string): string[] =>
  bytes.byteLength > assemblyMaxBytes
    ? [`${name} is ${bytes.byteLength} bytes, over ${assemblyMaxBytes}`]
    : [];

const viteBuild = (outDir: string) => {
  const result = spawnSync(
    process.execPath,
    [
      join(repo, 'node_modules', 'vite', 'bin', 'vite.js'),
      'build',
      '--config',
      'vite.assembly.config.ts',
      '--outDir',
      outDir,
      '--logLevel',
      'error',
    ],
    {
      cwd: join(repo, 'apps', 'assistant'),
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production' },
    },
  );
  if (result.status !== 0)
    throw new Error(`the assembly did not build:\n${result.error?.message ?? result.stderr}`);
};

export const buildAssembly = (outDir: string = defaultAssemblyDir): AssemblyManifest => {
  const work = mkdtempSync(join(tmpdir(), 'genki-assembly-'));
  try {
    viteBuild(work);
    const script = readFileSync(join(work, 'assembly.js'));
    const styles = readFileSync(join(work, 'assembly.css'));
    const problems = [
      ...scriptProblems(script.toString('utf8')),
      ...cssProblems(styles.toString('utf8')),
      ...sizeProblems(script, 'the script'),
      ...sizeProblems(styles, 'the stylesheet'),
    ];
    if (problems.length > 0)
      throw new Error(`the assembly is not servable:\n${problems.join('\n')}`);
    const manifest: AssemblyManifest = {
      script: fileName(script, 'js'),
      styles: [fileName(styles, 'css')],
    };
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, manifest.script), script);
    writeFileSync(join(outDir, manifest.styles[0] ?? ''), styles);
    writeFileSync(join(outDir, manifestName), `${JSON.stringify(manifest)}\n`);
    return manifest;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const built = buildAssembly(process.argv[2] ? resolve(process.argv[2]) : undefined);
  console.log(`assembly ${built.script} ${built.styles.join(' ')}`);
}
