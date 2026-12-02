#!/usr/bin/env bash
set -euo pipefail

group=$1
deployment=$2
state=$(az deployment group show -g "$group" -n "$deployment" --query properties.provisioningState -o tsv 2>/dev/null || true)
[ "$state" = Running ] || exit 0
az deployment group cancel -g "$group" -n "$deployment" || true
for _ in $(seq 1 60); do
  state=$(az deployment group show -g "$group" -n "$deployment" --query properties.provisioningState -o tsv)
  [ "$state" = Running ] || exit 0
  sleep 5
done
echo "Candidate deployment $deployment is still running after cancellation." >&2
exit 1
