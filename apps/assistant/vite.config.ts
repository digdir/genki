import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

const api = `http://localhost:${process.env.GENAI_API_PORT ?? 8080}`;
const proxyKey = process.env.GENAI_PROXY_KEY;
const hostname = process.env.VITE_GENKI_HOST;
const bff =
  proxyKey && hostname ? { 'genai-proxy-key': proxyKey, 'x-forwarded-host': hostname } : undefined;
// A *.localhost name the browser asked for wins, so one dev server also serves the login host.
const forwardHost = {
  configure: (proxy: { on: (event: 'proxyReq', handler: ProxyReq) => void }) =>
    proxy.on('proxyReq', (request, incoming) => {
      const asked = (incoming.headers.host ?? '').split(':')[0] ?? '';
      if (asked.endsWith('.localhost')) request.setHeader('x-forwarded-host', asked);
    }),
};
// A hosted client admits writes only from its own hostnames' origins, so the dev server, which
// stands in for VITE_GENKI_HOST, sends that origin on instead of its own localhost one.
const hostedOrigin = {
  configure: (proxy: { on: (event: 'proxyReq', handler: ProxyReq) => void }) =>
    proxy.on('proxyReq', (request, incoming) => {
      const origin = incoming.headers.origin ?? '';
      if (hostname && /^https?:\/\/localhost(:\d+)?$/.test(origin))
        request.setHeader('origin', `https://${hostname}`);
    }),
};
type ProxyReq = (
  request: { setHeader: (name: string, value: string) => void },
  incoming: { headers: { host?: string; origin?: string } },
) => void;
const cert = process.env.ASSISTANT_TLS_CERT;
const key = process.env.ASSISTANT_TLS_KEY;

export default defineConfig({
  plugins: [react()],
  resolve: { conditions: ['source', ...defaultClientConditions] },
  // The lazy chunks import only the entry, so there is nothing to preload.
  build: { modulePreload: false },
  server: {
    port: 5179,
    ...(cert && key ? { https: { cert: readFileSync(cert), key: readFileSync(key) } } : {}),
    proxy: {
      '/api': {
        target: api,
        rewrite: (p) => p.replace(/^\/api/, ''),
        ...(bff ? { headers: bff, ...forwardHost } : hostname ? hostedOrigin : {}),
      },
      // As nginx does in the apps image: /auth/ goes to the API's BFF with the hostname and the proxy key.
      ...(bff
        ? {
            '/auth/': {
              target: api,
              rewrite: (p: string) => `/bff${p}`,
              headers: bff,
              ...forwardHost,
            },
          }
        : {}),
    },
  },
});
