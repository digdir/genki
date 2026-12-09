#!/usr/bin/env bash
set -euo pipefail

api=https://api.github.com
owner=digdir
repo=genki

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

if [ -n "${GITHUB_APP_KEY:-}" ]; then
  now=$(date +%s)
  header=$(printf '{"alg":"RS256","typ":"JWT"}' | b64url)
  payload=$(printf '{"iat":%d,"exp":%d,"iss":"%s"}' "$((now - 60))" "$((now + 540))" "$GITHUB_APP_ID" | b64url)
  signature=$(printf '%s.%s' "$header" "$payload" | openssl dgst -sha256 -sign <(printf '%s\n' "$GITHUB_APP_KEY") | b64url)
  token=$(curl -fsS -X POST -H "Authorization: Bearer $header.$payload.$signature" -H 'Accept: application/vnd.github+json' \
    "$api/app/installations/$GITHUB_APP_INSTALLATION_ID/access_tokens" | jq -r .token)
elif [ -n "${GITHUB_PAT:-}" ]; then
  token=$GITHUB_PAT
else
  echo 'genki runner: no GitHub credential' >&2
  exit 1
fi

if [ "${RUNNER_SCOPE:-}" = org ]; then
  url=https://github.com/$owner
  endpoint=$api/orgs/$owner/actions/runners/registration-token
  group=(--runnergroup genki)
elif [ "${RUNNER_SCOPE:-}" = repo ]; then
  url=https://github.com/$owner/$repo
  endpoint=$api/repos/$owner/$repo/actions/runners/registration-token
  group=()
else
  echo 'genki runner: RUNNER_SCOPE must be org or repo' >&2
  exit 1
fi

registration=$(curl -fsS -X POST -H "Authorization: Bearer $token" -H 'Accept: application/vnd.github+json' "$endpoint" | jq -r .token)
unset token GITHUB_APP_KEY GITHUB_PAT

if [ -d /cache ]; then
  install -d -o runner -g runner /cache/npm
fi

exec setpriv --reuid=runner --regid=runner --init-groups --inh-caps=-all --no-new-privs \
  env -i \
  HOME=/home/runner \
  PATH="$PATH" \
  LANG=C.UTF-8 \
  MISE_DATA_DIR="$MISE_DATA_DIR" \
  MISE_CACHE_DIR="$MISE_CACHE_DIR" \
  PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_BROWSERS_PATH" \
  npm_config_cache=/cache/npm \
  ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/genki-runner/job-started.sh \
  RUNNER_URL="$url" \
  RUNNER_LABELS="$RUNNER_LABELS" \
  RUNNER_GROUP_ARGS="${group[*]:-}" \
  RUNNER_TOKEN="$registration" \
  /opt/genki-runner/start-runner.sh
