import react from '@vitejs/plugin-react';
import { pdfjsAssets } from '../../scripts/vite-pdfjs';
import { bffProxy, ownLocalhost } from '../../scripts/vite-bff';
import { defaultClientConditions, defineConfig } from 'vite';
import { buildAtlasPage } from '../../scripts/build-atlas';
import { systemAtlas } from '../../scripts/vite-atlas';

export default defineConfig({
  plugins: [react(), pdfjsAssets(), ownLocalhost('console'), systemAtlas(buildAtlasPage)],
  resolve: { conditions: ['source', ...defaultClientConditions] },
  server: {
    port: 5174,
    proxy: bffProxy(
      `http://localhost:${process.env.GENAI_API_PORT ?? 8080}`,
      process.env.GENAI_PROXY_KEY,
    ),
  },
});
