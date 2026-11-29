import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryBlobStore } from '@genai/port-blob';
import type { Principal } from '@genai/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assemblyVersion, defaultAssemblyDir, readAssembly, type Assembly } from './assembly.js';
import { bootPlatform, digdir, files, principals, testService } from './testkit.js';

const kaAddress = /^\/v1\/assembly\/[0-9a-f]{64}\.(js|css)$/;

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const assemblyOf = (script: string, sheet: string, version = '2026.11.29-b302b46f'): Assembly => {
  const scriptName = `${sha(script)}.js`;
  const sheetName = `${sha(sheet)}.css`;
  return {
    version,
    script: scriptName,
    styles: [sheetName],
    files: new Map([
      [scriptName, new TextEncoder().encode(script)],
      [sheetName, new TextEncoder().encode(sheet)],
    ]),
  };
};

const script = `export const contract = 1;\n${'// fill\n'.repeat(400)}export const mountAssistant = () => ({ unmount() {} });\n`;
const sheet = `.uib-x { color: red; }\n${'.uib-y { margin: 0; }\n'.repeat(200)}`;

const anyone = (
  send: Awaited<ReturnType<typeof bootPlatform>>['app'],
  path: string,
  headers = {},
) => send.request(path, { headers });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the assistant assembly’s files (/v1/assembly/{sha256}.{js|css})', () => {
  it('serves this deploy’s script and stylesheet to anyone, immutable, named by the SHA-256 of the bytes', async () => {
    const assembly = assemblyOf(script, sheet);
    const { app } = await bootPlatform({ assembly });

    const js = await anyone(app, `/v1/assembly/${assembly.script}`);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(js.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const bytes = new Uint8Array(await js.arrayBuffer());
    expect(`${createHash('sha256').update(bytes).digest('hex')}.js`).toBe(assembly.script);

    const css = await anyone(app, `/v1/assembly/${assembly.styles[0]}`);
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(await css.text()).toBe(sheet);
  });

  it('gives every other name a 404', async () => {
    const assembly = assemblyOf(script, sheet);
    const { app } = await bootPlatform({ assembly });
    const hash = assembly.script.slice(0, 64);
    for (const name of [
      `${hash}.css`,
      `${hash.toUpperCase()}.js`,
      `${hash}.js.map`,
      `${hash}`,
      `${'0'.repeat(64)}.js`,
      `${hash.slice(1)}.js`,
      'assembly.json',
      '..%2Fassembly.json',
    ]) {
      const res = await anyone(app, `/v1/assembly/${name}`);
      expect(res.status, name).toBe(404);
      expect(res.headers.get('content-type'), name).toBe('application/problem+json');
      expect(((await res.json()) as { type: string }).type, name).toBe(
        'urn:genai:problem:assembly-not-found',
      );
    }
  });

  it('never compresses a file, so the bytes sent are the bytes named', async () => {
    const assembly = assemblyOf(script, sheet);
    const { app } = await bootPlatform({ assembly });
    const res = await anyone(app, `/v1/assembly/${assembly.script}`, {
      'accept-encoding': 'gzip, br',
    });
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(await res.text()).toBe(script);
  });

  it('keeps serving an earlier deploy’s assembly after the next deploy', async () => {
    const blobStore = new InMemoryBlobStore();
    const earlier = assemblyOf(script, sheet, 'earlier');
    const first = await bootPlatform({ blobStore, assembly: earlier });
    await vi.waitFor(async () =>
      expect((await anyone(first.app, `/v1/assembly/${earlier.script}`)).status).toBe(200),
    );
    await vi.waitFor(async () =>
      expect(
        await blobStore.head({ tenant: '991825827', path: `assembly/${earlier.script}` }),
      ).toBeTruthy(),
    );

    const later = assemblyOf(`${script}// later\n`, `${sheet}/* later */\n`, 'later');
    const { app } = await bootPlatform({ blobStore, assembly: later });

    const old = await anyone(app, `/v1/assembly/${earlier.script}`);
    expect(old.status).toBe(200);
    expect(await old.text()).toBe(script);
    expect((await anyone(app, `/v1/assembly/${earlier.styles[0]}`)).status).toBe(200);
  });

  it('refuses a kept file whose bytes no longer match its name', async () => {
    const blobStore = new InMemoryBlobStore();
    const name = `${sha(script)}.js`;
    await blobStore.put(
      { tenant: '991825827', path: `assembly/${name}` },
      new TextEncoder().encode(`${script}alert(1);\n`),
      'text/javascript',
    );
    const { app } = await bootPlatform({ blobStore });
    expect((await anyone(app, `/v1/assembly/${name}`)).status).toBe(404);
  });
});

describe('the assembly in a service’s interface', () => {
  const shown = {
    layout: {
      version: 1,
      zones: { primary: [{ block: 'threads' }], main: [{ block: 'chat' }], secondary: [] },
    },
  };

  it('names this deploy’s script and stylesheets at addresses a hosted frontend accepts', async () => {
    const assembly = assemblyOf(script, sheet);
    const { app, platform } = await bootPlatform({
      assembly,
      people: { kari: principals.kari as Principal },
      policy: () => ({ decide: async () => ({ allow: true }) }),
    });
    await platform.directory.ensure(
      { orgNumber: digdir, name: 'Digdir', status: 'active' },
      'platform:seed',
    );
    const d = testService('klarsprak', digdir);
    const published = await platform.definitions.publish(
      { ...d, spec: { ...d.spec, interface: shown } },
      'test',
      'test',
      files,
    );

    const res = await app.request('/v1/models/klarsprak__default/interface', {
      headers: { authorization: 'Bearer kari' },
    });

    expect(published.ok).toBe(true);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      assembly: { version: string; script: string; styles: string[] };
    };
    expect(body.assembly).toEqual({
      version: '2026.11.29-b302b46f',
      script: `/v1/assembly/${assembly.script}`,
      styles: [`/v1/assembly/${assembly.styles[0]}`],
    });
    for (const address of [body.assembly.script, ...body.assembly.styles])
      expect(address).toMatch(kaAddress);
    const served = await anyone(app, body.assembly.script);
    expect(await served.text()).toBe(script);
  });
});

describe('reading the assembly a deploy built', () => {
  const dirWith = (entries: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'genki-assembly-test-'));
    dirs.push(dir);
    for (const [name, text] of Object.entries(entries)) writeFileSync(join(dir, name), text);
    return dir;
  };

  it('reads the files the manifest names and checks each name is the hash of its bytes', () => {
    const js = `${sha(script)}.js`;
    const css = `${sha(sheet)}.css`;
    const dir = dirWith({
      [js]: script,
      [css]: sheet,
      'assembly.json': JSON.stringify({ script: js, styles: [css] }),
    });
    const read = readAssembly(dir, 'v');
    expect(read?.script).toBe(js);
    expect(new TextDecoder().decode(read?.files.get(css))).toBe(sheet);
  });

  it('refuses to start with a file whose name is not the hash of its bytes', () => {
    const js = `${sha(script)}.js`;
    const css = `${sha(sheet)}.css`;
    const dir = dirWith({
      [js]: `${script}// changed\n`,
      [css]: sheet,
      'assembly.json': JSON.stringify({ script: js, styles: [css] }),
    });
    expect(() => readAssembly(dir, 'v')).toThrow(/SHA-256/);
  });

  it('refuses a stylesheet named as a script', () => {
    const js = `${sha(sheet)}.js`;
    const dir = dirWith({
      [js]: sheet,
      'assembly.json': JSON.stringify({ script: `${sha(script)}.css`, styles: [js] }),
      [`${sha(script)}.css`]: script,
    });
    expect(() => readAssembly(dir, 'v')).toThrow(/SHA-256/);
  });

  it('reads it where the build puts it', () => {
    expect(join(defaultAssemblyDir)).toMatch(/[\\/]apps[\\/]api[\\/]dist[\\/]assembly[\\/]$/);
  });

  it('has no assembly where none was built', () => {
    expect(readAssembly(dirWith({}), 'v')).toBeUndefined();
  });

  it('versions the assembly by the commit’s day and the commit', () => {
    expect(assemblyVersion('b302b46f0123456789', '2026-11-29T04:00:00.000Z')).toBe(
      '2026.11.29-b302b46f',
    );
    expect(assemblyVersion('dev')).toBe('dev');
  });
});
