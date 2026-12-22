import { existsSync, globSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import assistant from '../apps/assistant/vite.config.ts';
import consoleApp from '../apps/console/vite.config.ts';
import portal from '../apps/portal/vite.config.ts';
import { pdfjsAssets, pdfjsFiles } from './vite-pdfjs.ts';

const repo = join(import.meta.dirname, '..');
const read = (file: string) => readFileSync(join(repo, file), 'utf8');

describe('the files pdf.js loads by address', () => {
  it('serves the worker, the decoders that need no WebAssembly and the fonts, under the version', () => {
    const files = [...pdfjsFiles()];
    const { version } = JSON.parse(read('node_modules/pdfjs-dist/package.json')) as {
      version: string;
    };
    const names = files.map(([name]) => name);
    for (const name of [
      'pdf.worker.js',
      'wasm/openjpeg_nowasm_fallback.js',
      'wasm/jbig2_nowasm_fallback.js',
      'standard_fonts/LiberationSans-Regular.ttf',
    ])
      expect(names).toContain(`assets/pdfjs-${version}/${name}`);
    expect(files.filter(([, file]) => !existsSync(file))).toEqual([]);
  });

  it.each(['/', '/preview/'])('are served in development for an app at %s', (base) => {
    let serve = (_req: unknown, _res: unknown, _next: () => void) => {};
    const server = { config: { base }, middlewares: { use: (fn: typeof serve) => (serve = fn) } };
    (pdfjsAssets().configureServer as (server: unknown) => void)(server);
    const worker = [...pdfjsFiles().keys()][0];
    const served = (url: string) => {
      const res = new PassThrough();
      let passed = false;
      serve({ url }, Object.assign(res, { setHeader: () => {} }), () => (passed = true));
      res.destroy();
      return !passed;
    };
    expect(served(`${base}${worker}`)).toBe(true);
    expect(served(`${base}src/main.tsx`)).toBe(false);
  });

  it.each([
    ['the assistant, which shows Dokumentvisning', assistant],
    ['the console, which shows a document’s parts', consoleApp],
    ['the portal, which shows a document’s parts', portal],
  ])('are served by %s', (_app, config) => {
    const plugins = (config.plugins ?? []).flat() as { name?: string }[];
    expect(plugins.map((plugin) => plugin.name)).toContain('pdfjs-assets');
  });

  it('are served by every app that imports the view that draws a document’s parts', async () => {
    const draws = globSync('apps/*/src/**/*.{ts,tsx}', { cwd: repo })
      .filter((file) => /['"]@genai\/ui-blocks\/document-parts['"]/.test(read(file)))
      .map((file) => file.split(sep)[1]);
    expect(draws).toEqual(expect.arrayContaining(['console', 'portal']));
    for (const app of new Set(draws)) {
      const { default: config } = (await import(join(repo, `apps/${app}/vite.config.ts`))) as {
        default: { plugins?: unknown[] };
      };
      const plugins = (config.plugins ?? []).flat() as { name?: string }[];
      expect(
        plugins.map((plugin) => plugin.name),
        app,
      ).toContain('pdfjs-assets');
    }
  });

  it('is asked for at the addresses the app serves, and the browser and the worker share a version', () => {
    const browser = read('packages/ui-blocks/src/document-view/pdfjs.ts');
    expect(browser).toContain('`${base}assets/pdfjs-${version}/`');
    for (const part of ['pdf.worker.js', 'wasm/', 'cmaps/', 'standard_fonts/'])
      expect(browser).toContain(`\${files}${part}`);
    const range = (file: string) =>
      (JSON.parse(read(file)) as { dependencies: Record<string, string> }).dependencies[
        'pdfjs-dist'
      ];
    expect(range('packages/ui-blocks/package.json')).toBe(
      range('packages/providers-documents/package.json'),
    );
  });
});
