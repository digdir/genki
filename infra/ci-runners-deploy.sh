#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Deploys genki's self-hosted CI runners (docs/adr/0092-self-hosted-ci-runners-trial.md) by hand.

  infra/ci-runners-deploy.sh [--jobs] [--scope org|repo] [--credential app|pat]
                             [--app-id ID] [--installation-id ID] [--location norwayeast]

Without --jobs: the resource group, network, environment, registry, vault, cache share,
identities and budget, and no runner. With --jobs: also the two runner jobs and the weekly
cache purge; put the GitHub credential in the vault and push the image first.
EOF
}

jobs=false
scope=org
credential=app
app_id=''
installation_id=''
location=norwayeast
group=rg-genki-ci-runners-noe
alerts_group=rg-genki-test-weu
alerts_name=genai-test-alerts

while [ $# -gt 0 ]; do
  case "$1" in
    --jobs) jobs=true ;;
    --scope) scope=$2; shift ;;
    --credential) credential=$2; shift ;;
    --app-id) app_id=$2; shift ;;
    --installation-id) installation_id=$2; shift ;;
    --location) location=$2; shift ;;
    -h | --help) usage; exit 0 ;;
    ?*) usage >&2; exit 2 ;;
  esac
  shift
done

if [ "$jobs" = true ] && [ "$credential" = app ] && { [ -z "$app_id" ] || [ -z "$installation_id" ]; }; then
  echo 'With --jobs and --credential app, give --app-id and --installation-id.' >&2
  exit 2
fi

subscription=$(az account show --query id -o tsv)
subscription_name=$(az account show --query name -o tsv)
action_group="/subscriptions/$subscription/resourceGroups/$alerts_group/providers/Microsoft.Insights/actionGroups/$alerts_name"
here=$(cd "$(dirname "$0")" && pwd)
deployment="ci-runners-$(date -u +%Y%m%d%H%M%S)"

params=(
  location="$location"
  resourceGroupName="$group"
  jobsEnabled="$jobs"
  runnerScope="$scope"
  credentialKind="$credential"
  githubAppId="$app_id"
  githubAppInstallationId="$installation_id"
  alertsActionGroupId="$action_group"
)

cat <<EOF
This deploys to subscription $subscription_name ($subscription):

  resource group      $group in $location (created if missing)
  network             genki-ci-vnet, subnet runners, service endpoint for Storage
  environment         genki-ci-env (Consumption, internal, in that subnet)
  registry            genkicirunners<suffix> (Basic), AcrPull for genki-ci-runner-id, AcrPush for genki-ci-push-id
  key vault           genki-ci-<suffix> (RBAC); the credential secret is yours to add
  cache share         genkicicache<suffix>/cache (Premium NFS, 100 GiB, runner subnet only)
  logs                genki-ci-logs (30 days)
  budget              5,000 a month on $group, alerts at 70 % and 100 % to $alerts_name
  runner jobs         $([ "$jobs" = true ] && echo "genki-ci-runner-small and genki-ci-runner-large, scope $scope, credential $credential, and genki-ci-cache-purge" || echo 'none (run again with --jobs)')

Nothing in genki's own resource groups changes.
EOF

az deployment sub what-if --location "$location" --name "$deployment" \
  --template-file "$here/ci-runners.bicep" --parameters "${params[@]}"

read -r -p 'Type yes to deploy: ' answer
if [ "$answer" != yes ]; then
  echo 'Nothing deployed.'
  exit 1
fi

az deployment sub create --location "$location" --name "$deployment" \
  --template-file "$here/ci-runners.bicep" --parameters "${params[@]}" \
  --query properties.outputs -o jsonc
