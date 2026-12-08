import type { Plugin } from 'vite';
import { atlasScriptFile, separateAtlasScript } from '../apps/console/src/atlas-page.ts';

// The page is git-ignored: the console builds it on every dev request, to match the branch, and once per build.
export const systemAtlas = (build: () => string): Plugin => ({
  name: 'system-atlas',
  configureServer(server) {
    server.middlewares.use('/system-atlas.html', (_req, res) => {
      const html = build();
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(html);
    });
  },
  generateBundle() {
    const page = separateAtlasScript(build());
    this.emitFile({ type: 'asset', fileName: 'system-atlas.html', source: page.html });
    this.emitFile({ type: 'asset', fileName: atlasScriptFile, source: page.script });
  },
});
