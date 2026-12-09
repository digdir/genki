#!/usr/bin/env bash
set -euo pipefail

cd /home/runner
read -r -a group <<< "${RUNNER_GROUP_ARGS:-}"
./config.sh --unattended --ephemeral --disableupdate --no-default-labels \
  --url "$RUNNER_URL" --token "$RUNNER_TOKEN" --labels "$RUNNER_LABELS" \
  --name "genki-$(hostname)" "${group[@]}"
unset RUNNER_TOKEN RUNNER_GROUP_ARGS
exec ./run.sh
