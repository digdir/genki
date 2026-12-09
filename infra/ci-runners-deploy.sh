#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Deploys genki's self-hosted CI runners (docs/adr/0092-self-hosted-ci-runners-trial.md) by hand.

  infra/ci-runners-deploy.sh [--pool] [--instances 2|3] [--runners-per-vm 2|3]
                             [--scope org|repo] [--credential app|pat]
                             [--app-id ID] [--installation-id ID] [--location norwayeast]

Without --pool: the resource group, network, NAT gateway, registry, vault, identities and
budget, and no VM. With --pool: also the scale set and its weekday schedule; put the GitHub
credential in the vault and push the image first.
EOF
}

pool=false
instances=2
per_vm=3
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
    --pool) pool=true ;;
    --instances) instances=$2; shift ;;
    --runners-per-vm) per_vm=$2; shift ;;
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

if [ "$pool" = true ] && [ "$credential" = app ] && { [ -z "$app_id" ] || [ -z "$installation_id" ]; }; then
  echo 'With --pool and --credential app, give --app-id and --installation-id.' >&2
  exit 2
fi

subscription=$(az account show --query id -o tsv)
subscription_name=$(az account show --query name -o tsv)
action_group="/subscriptions/$subscription/resourceGroups/$alerts_group/providers/Microsoft.Insights/actionGroups/$alerts_name"
here=$(cd "$(dirname "$0")" && pwd)
deployment="ci-runners-$(date -u +%Y%m%d%H%M%S)"
keys=$(mktemp -d)
trap 'rm -rf -- "$keys"' EXIT
ssh-keygen -q -t ed25519 -N '' -C genki-ci-unused -f "$keys/id"
ssh_key=$(cat "$keys/id.pub")

params=(
  location="$location"
  resourceGroupName="$group"
  poolEnabled="$pool"
  instanceCount="$instances"
  runnersPerVm="$per_vm"
  adminSshPublicKey="$ssh_key"
  runnerScope="$scope"
  credentialKind="$credential"
  githubAppId="$app_id"
  githubAppInstallationId="$installation_id"
  alertsActionGroupId="$action_group"
)

cat <<EOF
This deploys to subscription $subscription_name ($subscription):

  resource group      $group in $location (created if missing)
  network             genki-ci-vnet 10.90.0.0/24, no inbound, outbound only through genki-ci-nat
  registry            genkicirunners<suffix> (Basic), AcrPull for genki-ci-runner-id, AcrPush for genki-ci-push-id
  key vault           genki-ci-<suffix> (RBAC); the credential secret is yours to add
  budget              2,500 a month on $group, alerts at 1,500 and 2,500 to $alerts_name
  runner pool         $([ "$pool" = true ] && echo "genki-ci-pool, $instances x Standard_D4ads_v5 with $per_vm runners each, Monday to Friday 07:00 to 18:00 Oslo time, scope $scope, credential $credential" || echo 'none (run again with --pool)')
  ssh key             made for this run and thrown away; sshd is off on the VMs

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
