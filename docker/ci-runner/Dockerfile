FROM ghcr.io/actions/actions-runner:2.338.2@sha256:6d0b2d80d80f143f77dcb676e50920100bbb547e39e883454d57f45ab8c31300

USER root
SHELL ["/bin/bash", "-euo", "pipefail", "-c"]

ARG MISE_VERSION=2026.12.6
ARG MISE_SHA256=073b574ef96a105ce36b0a7cfd714f5f2030b4da6639a5189e08cf95d32377a8
ARG ACTIONLINT_VERSION=1.7.12
ARG ACTIONLINT_SHA256=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
ARG GITLEAKS_VERSION=8.28.0
ARG GITLEAKS_SHA256=a65b5253807a68ac0cafa4414031fd740aeb55f54fb7e55f386acb52e6a840eb
ARG GH_VERSION=2.106.1
ARG GH_SHA256=1bbab1a7006c882dcfb729ea48dd592958b0a681b38da26692018f941955266d
ARG PLAYWRIGHT_VERSION

ENV MISE_DATA_DIR=/opt/mise \
    MISE_CACHE_DIR=/opt/mise/cache \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    PATH=/opt/mise/shims:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl docker.io git iptables jq openssl python3 python3-pyflakes python3-venv shellcheck unzip util-linux xz-utils \
 && rm -rf /var/lib/apt/lists/* \
 && gpasswd -d runner sudo \
 && rm -f /etc/sudoers.d/runner

WORKDIR /tmp/tools
RUN fetch() { curl -fsSL -o "$1" "$2" && echo "$3  $1" | sha256sum -c -; } \
 && fetch mise.tar.gz "https://github.com/jdx/mise/releases/download/v${MISE_VERSION}/mise-v${MISE_VERSION}-linux-x64.tar.gz" "$MISE_SHA256" \
 && tar -xzf mise.tar.gz && install -m 0755 mise/bin/mise /usr/local/bin/mise \
 && fetch actionlint.tar.gz "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz" "$ACTIONLINT_SHA256" \
 && tar -xzf actionlint.tar.gz actionlint && install -m 0755 actionlint /usr/local/bin/actionlint \
 && fetch gitleaks.tar.gz "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" "$GITLEAKS_SHA256" \
 && tar -xzf gitleaks.tar.gz gitleaks && install -m 0755 gitleaks /usr/local/bin/gitleaks \
 && fetch gh.tar.gz "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.tar.gz" "$GH_SHA256" \
 && tar -xzf gh.tar.gz && install -m 0755 "gh_${GH_VERSION}_linux_amd64/bin/gh" /usr/local/bin/gh \
 && cd / && rm -rf /tmp/tools

WORKDIR /home/runner
COPY mise.toml /opt/genki-runner/mise.toml
COPY mise.toml /etc/mise/config.toml
RUN cd /opt/genki-runner && mise trust mise.toml && mise install \
 && install -m 0755 "$(mise which node)" /opt/genki-runner/node \
 && test -n "$PLAYWRIGHT_VERSION" \
 && mise exec -- npx --yes "playwright-core@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
 && rm -rf /root/.npm /var/lib/apt/lists/* \
 && chown -R runner:runner /opt/mise /opt/ms-playwright

COPY scripts/ci-runner-hook.ts /opt/genki-runner/ci-runner-hook.ts
COPY docker/ci-runner/maintainers.json /opt/genki-runner/maintainers.json
COPY docker/ci-runner/entrypoint.sh docker/ci-runner/start-runner.sh docker/ci-runner/job-started.sh /opt/genki-runner/
COPY docker/ci-runner/test-images.tar /opt/genki-runner/test-images.tar
RUN chmod 0755 /opt/genki-runner/*.sh \
 && chmod 0644 /opt/genki-runner/ci-runner-hook.ts /opt/genki-runner/maintainers.json /opt/genki-runner/mise.toml /opt/genki-runner/test-images.tar \
 && tar -tf /opt/genki-runner/test-images.tar manifest.json > /dev/null \
 && /opt/genki-runner/node /opt/genki-runner/ci-runner-hook.ts /opt/genki-runner/maintainers.json --check-list \
 && dockerd --version && actionlint -version && shellcheck --version && gitleaks version && gh --version

ENTRYPOINT ["/opt/genki-runner/entrypoint.sh"]
