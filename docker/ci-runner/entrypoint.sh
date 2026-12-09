#!/usr/bin/env bash
set -euo pipefail

if [ -z "${RUNNER_TOKEN:-}" ] || [ -z "${RUNNER_URL:-}" ] || [ -z "${RUNNER_LABELS:-}" ]; then
  echo 'genki runner: RUNNER_TOKEN, RUNNER_URL and RUNNER_LABELS are required' >&2
  exit 1
fi
registration=$RUNNER_TOKEN
unset RUNNER_TOKEN

dockerd > /var/log/dockerd.log 2>&1 &
for _ in $(seq 1 60); do
  docker info > /dev/null 2>&1 && break
  sleep 1
done
if ! docker info > /dev/null 2>&1; then
  echo 'genki runner: Docker did not start' >&2
  exit 1
fi
docker load -q -i /opt/genki-runner/test-images.tar > /dev/null

setpriv --reuid=runner --regid=runner --init-groups --inh-caps=-all --no-new-privs \
  env -i \
  HOME=/home/runner \
  PATH="$PATH" \
  LANG=C.UTF-8 \
  MISE_DATA_DIR="$MISE_DATA_DIR" \
  MISE_CACHE_DIR="$MISE_CACHE_DIR" \
  PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_BROWSERS_PATH" \
  ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/genki-runner/job-started.sh \
  RUNNER_URL="$RUNNER_URL" \
  RUNNER_LABELS="$RUNNER_LABELS" \
  RUNNER_GROUP_ARGS="${RUNNER_GROUP_ARGS:-}" \
  RUNNER_TOKEN="$registration" \
  /opt/genki-runner/start-runner.sh
