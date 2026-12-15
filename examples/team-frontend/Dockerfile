# syntax=docker/dockerfile:1.28@sha256:bb22d9815c728170f72750f4e5b0d672e06176142e1d602c7e66c050100b7e5b
FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c AS build
WORKDIR /app
COPY package.json tsconfig.json genki.ts i18n.ts app.ts ./
RUN npm install --no-save --ignore-scripts --no-audit --no-fund typescript@6.0.3 && npx tsc -p .

FROM nginx:1.31.11-alpine@sha256:05bbdd396baa23e1a0d84ea5d8794b5fc2ff3f1039570159041fd859d7fec96e
# Run as nginx (uid 101), as nginx-unprivileged did: its last build is 1.31.7, behind nginx's own image.
RUN sed -i -e '/^user /d' -e 's#^pid .*#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf && \
    sed -i '/^http {/a \    client_body_temp_path /tmp/client_temp;\n    proxy_temp_path /tmp/proxy_temp;\n    fastcgi_temp_path /tmp/fastcgi_temp;\n    uwsgi_temp_path /tmp/uwsgi_temp;\n    scgi_temp_path /tmp/scgi_temp;' /etc/nginx/nginx.conf && \
    chown -R 101:0 /var/cache/nginx /etc/nginx && chmod -R g+w /var/cache/nginx /etc/nginx
USER 101
COPY --chmod=755 defaults.envsh /docker-entrypoint.d/15-defaults.envsh
COPY default.conf.template /etc/nginx/templates/default.conf.template
COPY index.html styles.css /usr/share/nginx/html/
COPY --from=build /app/dist/ /usr/share/nginx/html/
EXPOSE 8080
