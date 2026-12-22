import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pdfjsFiles } from './vite-pdfjs.ts';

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
