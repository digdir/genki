# syntax=docker/dockerfile:1.29@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
ARG NODE_IMAGE=node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
ARG NGINX_IMAGE=nginx:1.31.11-alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY . .
RUN npm ci --ignore-scripts --no-audit --no-fund
RUN npx tsc -b apps/api apps/worker
RUN node scripts/assembly-build.ts
RUN mkdir -p /out && \
    for dir in packages/* apps/*; do \
      mkdir -p "/out/$dir" && cp "$dir/package.json" "/out/$dir/" && \
      if [ -d "$dir/dist" ]; then cp -r "$dir/dist" "/out/$dir/"; fi; \
    done && \
    find /out/packages /out/apps -path '*/dist/*' \( -name '*.d.ts' -o -name '*.map' \) -delete && \
    for asset in $(cat docker/runtime-assets); do \
      mkdir -p "/out/$(dirname "$asset")" && cp -r "$asset" "/out/$asset" || exit 1; \
    done && \
    node scripts/docs-bundle.ts /out/genki-docs && \
    mkdir -p /out/scripts && cp scripts/knowledge-server-setup.ts scripts/platform-backup.ts scripts/hostname-binder.ts scripts/content-rewrap.ts scripts/setup.ts scripts/conversions-check.ts scripts/conversions-seed.ts scripts/conversions-rederive.ts scripts/docling-check.ts scripts/knowledge-filter-probe.ts /out/scripts/ && \
    cp package.json package-lock.json /out/

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY --from=build /out/ ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund \
    --workspace @genai/api --workspace @genai/worker

FROM ${NODE_IMAGE} AS node-runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /out/ ./
USER node

FROM build AS apps-build
RUN for app in portal console assistant; do \
      (cd "apps/$app" && npx vite build --outDir "/web/$app") || exit 1; \
    done
# The hosted app's own build once more, for the portal to frame as a service's preview at /preview/.
RUN cd apps/assistant && npx vite build --base /preview/ --outDir /web/portal/preview
RUN find /web -type f \( -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.html' \) \
      -size +1k -exec gzip -9 -k -n {} +

FROM ${NGINX_IMAGE} AS apps
# Run as nginx (uid 101), as nginx-unprivileged did: its last build is 1.31.7, behind nginx's own image.
RUN sed -i -e '/^user /d' -e 's#^pid .*#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf && \
    sed -i '/^http {/a \    client_body_temp_path /tmp/client_temp;\n    proxy_temp_path /tmp/proxy_temp;\n    fastcgi_temp_path /tmp/fastcgi_temp;\n    uwsgi_temp_path /tmp/uwsgi_temp;\n    scgi_temp_path /tmp/scgi_temp;' /etc/nginx/nginx.conf && \
    chown -R 101:0 /var/cache/nginx /etc/nginx && chmod -R g+w /var/cache/nginx /etc/nginx
USER 101
COPY --from=apps-build /web /usr/share/nginx/html
COPY docker/apps/default.conf.template /etc/genki/default.conf.template
COPY docker/apps/headers.conf /etc/nginx/genki-headers.conf
COPY --chmod=755 docker/apps/30-genki-config.sh /docker-entrypoint.d/30-genki-config.sh
EXPOSE 8080

FROM build AS recorder-apps
RUN for app in portal console; do \
      (cd "apps/$app" && VITE_API=mock npx vite build --outDir "/example-apps/$app") || exit 1; \
    done

FROM build AS recorder-files
RUN for path in $(cat docker/recorder-files); do \
      mkdir -p "/recorder/$(dirname "$path")" && cp -r "$path" "/recorder/$path" || exit 1; \
    done

FROM ${NODE_IMAGE} AS recorder
ENV NODE_ENV=production
RUN apt-get update && \
    apt-get install --yes --no-install-recommends ffmpeg && \
    npm install --global --no-audit --no-fund agent-browser@0.42.0 && \
    agent-browser install --with-deps && \
    rm -rf /root/.agent-browser /var/lib/apt/lists/*
WORKDIR /app
COPY --from=recorder-files --chown=node:node /recorder/ ./
COPY --from=recorder-apps --chown=node:node /example-apps/ ./example-apps/
ENV DEMO_EXAMPLE_APPS=/app/example-apps \
    DEMO_EXAMPLE_PORTAL_URL=http://portal.localhost:5173 \
    DEMO_EXAMPLE_CONSOLE_URL=http://console.localhost:5174
RUN mkdir -p demos/out && chown node:node demos/out
USER node
RUN agent-browser install
CMD ["sh", "-c", "node scripts/demo-apps.ts serve & { node scripts/demo-apps.ts ready || echo 'The example data apps did not start'; }; node scripts/demo.ts queued && { node scripts/demo.ts voice --queued || true; node scripts/demo.ts samples || true; exec node scripts/demo.ts recording --queued; }"]

FROM ${NODE_IMAGE} AS block-preview
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
RUN npm install --no-audit --no-fund --no-save --ignore-scripts playwright-core@1.64.1 && \
    npx playwright-core install --with-deps chromium-headless-shell && \
    rm -rf /var/lib/apt/lists/* /root/.npm
COPY --chown=node:node scripts/block-preview-renderer.ts ./
USER node
EXPOSE 8080
CMD ["node", "block-preview-renderer.ts"]

FROM node-runtime AS worker
CMD ["node", "apps/worker/dist/main.js"]

FROM node-runtime AS api
ARG SOURCE_DATE_EPOCH
ENV PORT=8080 APP_BUILT_AT=${SOURCE_DATE_EPOCH}
EXPOSE 8080
CMD ["node", "apps/api/dist/main.js"]
