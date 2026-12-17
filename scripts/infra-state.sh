#!/usr/bin/env bash
# Usage: infra-state.sh <bicepparam> <resource group> [force]; prints fingerprint=, infrastructure=, databaseFingerprint=, databases=, postgresCurrentStorageGB= and knowledgeCurrentStorageGB= (infra/README.md).
set -euo pipefail

params=$1
group=$2
force=${3:-false}

hash() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi; }

# What a full deploy adds to an apps-only one: the template and settings, minus the container apps behind their outputs.
compiled=$(az bicep build-params --file "$params" --stdout)
fingerprint=$(printf '%s' "$compiled" |
  jq -S -f "$(dirname "$0")/infra-fingerprint.jq" |
  hash | cut -d' ' -f1)
database_fingerprint=$(printf '%s' "$compiled" |
  jq -S --arg scope databases -f "$(dirname "$0")/infra-fingerprint.jq" |
  hash | cut -d' ' -f1)

# The newest deploy of main.bicep that applied, or tried to apply, the whole template, whether it succeeded or not.
newest=$(az deployment group list -g "$group" \
  --query "[?properties.parameters.postgresAdminGroupObjectId != null && properties.parameters.deployInfrastructure.value != \`false\`] | sort_by(@, &properties.timestamp) | [-1].{state: properties.provisioningState, fingerprint: properties.parameters.infraFingerprint.value}" \
  -o json)
state=$(jq -r '.state // ""' <<< "${newest:-null}")
last=$(jq -r '.fingerprint // ""' <<< "${newest:-null}")

infrastructure=true
if [ "$force" != true ] && [ "$state" = Succeeded ] && [ -n "$last" ] && [ "$last" = "$fingerprint" ]; then
  infrastructure=false
fi

database_newest=$(az deployment group list -g "$group" \
  --query "[?properties.parameters.postgresAdminGroupObjectId != null && properties.parameters.deployInfrastructure.value != \`false\` && properties.parameters.deployDatabases.value != \`false\`] | sort_by(@, &properties.timestamp) | [-1].{state: properties.provisioningState, fingerprint: properties.parameters.databaseFingerprint.value}" \
  -o json)
database_state=$(jq -r '.state // ""' <<< "${database_newest:-null}")
database_last=$(jq -r '.fingerprint // ""' <<< "${database_newest:-null}")
databases=true
if [ "$force" != true ] && [ "$database_state" = Succeeded ] && [ -n "$database_last" ] && [ "$database_last" = "$database_fingerprint" ]; then
  databases=false
fi
if [ "$databases" = true ]; then infrastructure=true; fi

servers=$(az postgres flexible-server list -g "$group" \
  --query "[].{name: name, size: storage.storageSizeGb}" \
  -o json)
postgres_current_storage_gb=$(jq -r '[.[] | select((.name // "") | test("-pg-[a-z0-9]+$")) | .size // 0] | max // 0' <<< "${servers:-[]}")
knowledge_current_storage_gb=$(jq -r '[.[] | select((.name // "") | test("-knowledge-[a-z0-9]+$")) | .size // 0] | max // 0' <<< "${servers:-[]}")

echo "fingerprint=$fingerprint"
echo "infrastructure=$infrastructure"
echo "databaseFingerprint=$database_fingerprint"
echo "databases=$databases"
echo "postgresCurrentStorageGB=$postgres_current_storage_gb"
echo "knowledgeCurrentStorageGB=$knowledge_current_storage_gb"
echo "newest full deploy: ${state:-none} ${last:-without a fingerprint}" >&2
