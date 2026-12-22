// @vitest-environment jsdom
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '@testing-library/dom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { kaOptions, kaProxy } from '../apps/assistant/src/assembly/ka-options.test-utils.ts';
import {
  buildAssembly,
  defaultAssemblyDir,
  cssProblems,
  manifestName,
  scriptProblems,
  sha256Hex,
  sizeProblems,
  type AssemblyManifest,
} from './assembly-build.ts';

document.getAnimations ??= () => [];

const kaAddress = /^\/v1\/assembly\/[0-9a-f]{64}\.(js|css)$/;

describe('what a servable assembly may hold', () => {
  it('refuses a stylesheet that refers to another file, and keeps inline data', () => {
    expect(cssProblems('.a{background:url(data:image/svg+xml;base64,AAAA)}')).toEqual([]);
    expect(cssProblems(".a{background:url('data:image/png;base64,AAAA')}")).toEqual([]);
    expect(cssProblems('.a{background:url(/fonts/inter.woff2)}')).toHaveLength(1);
    expect(cssProblems('.a{background:url( "https://cdn.example.no/a.png" )}')).toHaveLength(1);
    expect(cssProblems('.a{background:URL(a.png)}')).toHaveLength(1);
    expect(cssProblems("@import 'theme.css';")).toEqual(['imports another stylesheet']);
  });

  it('refuses a script that imports anything at run time', () => {
    expect(scriptProblems('const a=1;export{a as contract};')).toEqual([]);
    expect(scriptProblems('const u=import.meta.url;export{u};')).toEqual([]);
    expect(scriptProblems('import{a as b}from"react";export{b};')).toHaveLength(1);
    expect(scriptProblems('import"./side.js";')).toHaveLength(1);
    expect(scriptProblems('export{a as b}from"./chunk.js";')).toHaveLength(1);
    expect(scriptProblems('export*from"./c.js";')).toHaveLength(1);
    expect(scriptProblems('x();import * as R from "react";')).toHaveLength(1);
    expect(scriptProblems('const m=()=>import("./chunk.js");')).toEqual([
      'imports a chunk at run time',
    ]);
  });

  it('refuses a file over 8 MiB, the most a hosted frontend takes', () => {
    expect(sizeProblems(new Uint8Array(8 * 1024 * 1024), 'x')).toEqual([]);
    expect(sizeProblems(new Uint8Array(8 * 1024 * 1024 + 1), 'x')).toHaveLength(1);
  });
});

describe('the assembly in the api image', () => {
  it('is built into the dist the image ships', () => {
    const docker = readFileSync(join(import.meta.dirname, '..', 'Dockerfile'), 'utf8');
    const built = docker.indexOf('RUN node scripts/assembly-build.ts');
    expect(built).toBeGreaterThan(docker.indexOf('RUN npm ci'));
    expect(built).toBeLessThan(docker.indexOf('mkdir -p /out'));
    expect(defaultAssemblyDir).toBe(
      join(import.meta.dirname, '..', 'apps', 'api', 'dist', 'assembly'),
    );
  });
});

describe('the assembly a deploy builds', () => {
  let dir: string;
  let manifest: AssemblyManifest;
  const bytesOf = (name: string) => readFileSync(join(dir, name));

  beforeAll(() => {
    const cache = join(import.meta.dirname, '..', 'node_modules', '.cache');
    mkdirSync(cache, { recursive: true });
    dir = mkdtempSync(join(cache, 'genki-assembly-built-'));
    manifest = buildAssembly(dir);
  }, 120_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('names each file by the SHA-256 of its bytes, at an address a hosted frontend accepts', () => {
    expect(JSON.parse(bytesOf(manifestName).toString('utf8'))).toEqual(manifest);
    expect(manifest.styles).toHaveLength(1);
    for (const name of [manifest.script, ...manifest.styles]) {
      expect(`/v1/assembly/${name}`).toMatch(kaAddress);
      expect(name.slice(0, 64)).toBe(sha256Hex(bytesOf(name)));
    }
    expect(manifest.script.endsWith('.js')).toBe(true);
    expect(manifest.styles[0]?.endsWith('.css')).toBe(true);
  });

  it('holds the blocks’ and the assembly’s styles, with no reference to another file', () => {
    const css = bytesOf(manifest.styles[0] ?? '').toString('utf8');
    expect(cssProblems(css)).toEqual([]);
    expect(css).toContain('.uib-');
    expect(css).toContain('.uia-');
  });

  it('is one module that imports nothing and exports the contract', async () => {
    const js = bytesOf(manifest.script).toString('utf8');
    expect(scriptProblems(js)).toEqual([]);
    const loaded = (await import(/* @vite-ignore */ join(dir, manifest.script))) as Record<
      string,
      unknown
    >;
    expect(Object.keys(loaded).sort()).toEqual(['contract', 'mountAssistant']);
    expect(loaded.contract).toBe(1);
  });

  it('carries no pdf.js, whose files the API does not serve: a cited PDF opens in the browser’s viewer', () => {
    const js = bytesOf(manifest.script).toString('utf8');
    expect(js).toContain('no pdf.js in this bundle');
    expect(js).not.toContain('PasswordException');
  });

  it('mounts and unmounts with the options Kunnskapsassistenten sends, on React of its own', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}')),
    );
    const { mountAssistant } = (await import(/* @vite-ignore */ join(dir, manifest.script))) as {
      mountAssistant: (e: HTMLElement, o: unknown) => { unmount(): void };
    };
    const element = document.createElement('div');
    document.body.append(element);
    const proxy = kaProxy();
    const options = kaOptions(proxy);
    const mounted = mountAssistant(element, options);
    await waitFor(() => expect(element.querySelector('textarea, input')).not.toBeNull());
    await waitFor(() => expect(proxy).toHaveBeenCalled());
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.colorScheme).toBe('dark');
    expect(options.onError).not.toHaveBeenCalled();
    mounted.unmount();
    expect(element.childElementCount).toBe(0);
    element.remove();
    vi.unstubAllGlobals();
  });
});
