// Serves the files pdf.js loads by address when it draws a cited page (ADR 0095).
import { createReadStream, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';

const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));

/** Each file by its address in the app, with where it is on disk. */
export const pdfjsFiles = (): Map<string, string> => {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    version: string;
  };
  const base = `assets/pdfjs-${version}`;
  // Named `.js`: a server that does not know `.mjs` would send it as a file to download.
  const files = new Map([[`${base}/pdf.worker.js`, join(root, 'build', 'pdf.worker.min.mjs')]]);
  for (const folder of ['wasm', 'cmaps', 'standard_fonts'])
    for (const name of readdirSync(join(root, folder)))
      files.set(`${base}/${folder}/${name}`, join(root, folder, name));
  return files;
};

export const pdfjsAssets = (): Plugin => ({
  name: 'pdfjs-assets',
  configureServer(server) {
    const files = pdfjsFiles();
    // This runs before Vite takes the app's base off the address, such as the preview's `/preview/`.
    const { base } = server.config;
    server.middlewares.use((req, res, next) => {
      const path = (req.url ?? '').split('?', 1)[0] ?? '';
      const file = path.startsWith(base) ? files.get(path.slice(base.length)) : undefined;
      if (!file) return next();
      const script = /\.m?js$/.test(file);
      res.setHeader('content-type', script ? 'text/javascript' : 'application/octet-stream');
      createReadStream(file).pipe(res);
    });
  },
  generateBundle() {
    for (const [fileName, file] of pdfjsFiles())
      this.emitFile({ type: 'asset', fileName, source: readFileSync(file) });
  },
});

/** For a bundle served without those files: pdf.js that opens nothing, so the browser's viewer is shown. */
export const noPdfjs = (): Plugin => ({
  name: 'no-pdfjs',
  enforce: 'pre',
  resolveId: (id) => (id === 'pdfjs-dist' ? '\0no-pdfjs' : undefined),
  load: (id) =>
    id === '\0no-pdfjs'
      ? "export const version = ''; export const GlobalWorkerOptions = {}; export const getDocument = () => { throw new Error('no pdf.js in this bundle'); };"
      : undefined,
});
