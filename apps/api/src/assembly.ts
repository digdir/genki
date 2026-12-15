import { hasher } from '@genai/crypto-policy/node';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BlobStore } from '@genai/port-blob';
import { t } from './i18n/index.js';
import { documentAssemblyRoutes } from './openapi/assembly.js';
import type { PlatformModuleFactory } from './platform-modules.js';

export const assemblyFile = /^([0-9a-f]{64})\.(js|css)$/;

export const assemblyNotFoundType = 'urn:genai:problem:assembly-not-found';

export const assemblyPath = (name: string) => `/v1/assembly/${name}`;

export const defaultAssemblyDir = fileURLToPath(new URL('../dist/assembly/', import.meta.url));

const blobFolder = 'assembly';

const contentTypes = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };

export interface Assembly {
  version: string;
  script: string;
  styles: string[];
  files: ReadonlyMap<string, Uint8Array>;
}

export interface AssemblyAnswer {
  version: string;
  script: string;
  styles: string[];
}

const sha256Hex = (bytes: Uint8Array) => hasher('content').update(bytes).digest('hex');

const named = (name: string, bytes: Uint8Array) =>
  assemblyFile.exec(name)?.[1] === sha256Hex(bytes);

/** `2026.11.29-b302b46f`: the day the commit was made and the commit. */
export const assemblyVersion = (appVersion: string, builtAt?: string) =>
  builtAt ? `${builtAt.slice(0, 10).replaceAll('-', '.')}-${appVersion.slice(0, 8)}` : appVersion;

export const readAssembly = (dir: string, version: string): Assembly | undefined => {
  const manifest = join(dir, 'assembly.json');
  if (!existsSync(manifest)) return undefined;
  const { script, styles } = JSON.parse(readFileSync(manifest, 'utf8')) as {
    script: string;
    styles: string[];
  };
  const files = new Map<string, Uint8Array>();
  const wanted: [string, 'js' | 'css'][] = [
    [script, 'js'],
    ...styles.map((s) => [s, 'css'] as [string, 'css']),
  ];
  for (const [name, ext] of wanted) {
    const bytes = new Uint8Array(readFileSync(join(dir, name)));
    if (assemblyFile.exec(name)?.[2] !== ext || !named(name, bytes))
      throw new Error(`the assembly file ${name} is not named by its SHA-256`);
    files.set(name, bytes);
  }
  return { version, script, styles, files };
};

export const assemblyAnswer = (assembly: Assembly): AssemblyAnswer => ({
  version: assembly.version,
  script: assemblyPath(assembly.script),
  styles: assembly.styles.map(assemblyPath),
});

export const keepAssembly = async (blobs: BlobStore, tenant: string, assembly: Assembly) => {
  for (const [name, bytes] of assembly.files) {
    const key = { tenant, path: `${blobFolder}/${name}` };
    if (await blobs.head(key)) continue;
    await blobs.put(key, bytes, contentTypes[name.endsWith('.js') ? 'js' : 'css']);
  }
};

export const assemblyModule: PlatformModuleFactory = (deps) => ({
  id: 'assembly',
  mount: (app) => {
    documentAssemblyRoutes(app);
    const current = deps.assembly;
    if (current)
      void keepAssembly(deps.blobs, deps.platformTenant, current).catch((error: unknown) =>
        deps.logger?.('assembly not kept for later deploys', { error: String(error) }),
      );
    const stored = async (name: string) => {
      const known = current?.files.get(name);
      if (known) return known;
      const found = await deps.blobs.get({
        tenant: deps.platformTenant,
        path: `${blobFolder}/${name}`,
      });
      return found && named(name, found.body) ? found.body : undefined;
    };
    app.get('/v1/assembly/:file', async (c) => {
      const name = c.req.param('file') ?? '';
      const ext = assemblyFile.exec(name)?.[2] as 'js' | 'css' | undefined;
      const bytes = ext ? await stored(name) : undefined;
      if (!ext || !bytes)
        return c.json(
          { type: assemblyNotFoundType, title: t('problems.status404'), status: 404 },
          404,
          {
            'content-type': 'application/problem+json',
            'cache-control': 'no-store',
          },
        );
      return new Response(new Uint8Array(bytes), {
        headers: {
          'content-type': contentTypes[ext],
          'content-length': String(bytes.byteLength),
          'cache-control': 'public, max-age=31536000, immutable',
        },
      });
    });
  },
});
