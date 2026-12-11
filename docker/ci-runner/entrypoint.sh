#!/usr/bin/env bash
set -euo pipefail

handover=/run/genki-jitconfig
if [ ! -s "$handover" ]; then
  echo 'genki runner: no runner configuration was handed over' >&2
  exit 1
fi
jitconfig=$(cat "$handover")
rm -f "$handover"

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
  /opt/genki-runner/start-runner.sh "$jitconfig"
