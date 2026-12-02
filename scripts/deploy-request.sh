#!/usr/bin/env bash
set -euo pipefail

lookup_unavailable() {
  echo "Duplicate lookup unavailable; continuing with deployment." >&2
  echo 'proceed=true'
  exit 0
}

proceed=true
if [ "${FORCE_INFRASTRUCTURE:-false}" != true ] && [ "${RUN_ATTEMPT:-1}" = 1 ]; then
  created=$(gh api "repos/$REPO/actions/runs/$RUN_ID" | jq -er '.created_at') || lookup_unavailable
  latest=$(gh api "repos/$REPO/actions/runs?per_page=100" |
    jq -c --argjson current "$RUN_ID" '[.workflow_runs[] |
      select(.id != $current and .status == "completed") |
      select(.path == ".github/workflows/deploy.yml" or .path == ".github/workflows/infra.yml" or .path == ".github/workflows/rollback.yml")] |
      sort_by(.updated_at) | last') || lookup_unavailable
  if jq -e --arg sha "$SHA" --arg created "$created" '
    .path == ".github/workflows/deploy.yml" and .conclusion == "success" and
    .head_sha == $sha and .updated_at > $created' <<< "$latest" >/dev/null; then
    previous=$(jq -r .id <<< "$latest")
    target="deploy-${ENVIRONMENT}"
    if gh api "repos/$REPO/actions/runs/$previous/jobs?per_page=100" |
      jq -e --arg target "$target" 'any(.jobs[]; .name == $target and .conclusion == "success")' >/dev/null; then
      proceed=false
      echo "Request overlaps successful deploy $previous of $SHA to $ENVIRONMENT; skipping the duplicate." >&2
    fi
  fi
fi
echo "proceed=$proceed"
