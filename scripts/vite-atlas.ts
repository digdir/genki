import type { Plugin } from 'vite';
import { atlasScriptFile, separateAtlasScript } from '../apps/console/src/atlas-page.ts';

// Git-ignored page, built per dev request (requests during a build share it) and once per build.
export const systemAtlas = (build: () => Promise<string>): Plugin => {
  let running: Promise<string> | undefined;
  const current = () =>
    (running ??= build().finally(() => {
      running = undefined;
    }));
  return {
    name: 'system-atlas',
    configureServer(server) {
      server.middlewares.use('/system-atlas.html', (_req, res, next) => {
        current().then((html) => {
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.end(html);
        }, next);
      });
    },
    async generateBundle() {
      const page = separateAtlasScript(await build());
      this.emitFile({ type: 'asset', fileName: 'system-atlas.html', source: page.html });
      this.emitFile({ type: 'asset', fileName: atlasScriptFile, source: page.script });
    },
  };
};
