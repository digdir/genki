using '../main.bicep'

param environmentName = 'prod'
param location = 'westeurope'
param postgresAdminGroupObjectId = readEnvironmentVariable('PG_ADMIN_GROUP_OBJECT_ID')
param postgresAdminGroupName = readEnvironmentVariable('PG_ADMIN_GROUP_NAME')
param deployPrincipalId = readEnvironmentVariable('DEPLOY_PRINCIPAL_ID', '')
param appIdentityIsPostgresAdmin = true
param postgresSkuName = 'Standard_D2ds_v5'
param postgresSkuTier = 'GeneralPurpose'
param postgresStorageSizeGB = 64
param postgresBackupRetentionDays = 30
param postgresGeoRedundantBackup = 'Enabled'
param postgresHighAvailability = 'Disabled'
param minReplicas = 1
param maxReplicas = 3
param keyVaultPublicNetworkAccess = 'Enabled'

param addressPrefix = '10.41.0.0/16'
param appsSubnetPrefix = '10.41.0.0/23'
param postgresSubnetPrefix = '10.41.2.0/24'

// Prod's own knowledge server (ADR 0042), switched on when genki prod runs. It starts as test's does; the size and
// standby Kudos needs come later, as a change here. Geo-redundant backup is set only when the server is created.
// The workflows pass an unset variable as an empty value, which the default does not cover.
var knowledgeStage = readEnvironmentVariable('KNOWLEDGE_SERVER_STAGE', '')
param knowledgeServerStage = empty(knowledgeStage) ? 'none' : knowledgeStage
param knowledgePostgresSkuName = 'Standard_D2ds_v5'
param knowledgePostgresSkuTier = 'GeneralPurpose'
param knowledgePostgresStorageSizeGB = 64
param knowledgePostgresVCores = 2
param knowledgePostgresBackupRetentionDays = 7
param knowledgePostgresGeoRedundantBackup = 'Disabled'
param knowledgePostgresHighAvailability = 'Disabled'
param knowledgeAddressPrefix = '10.42.0.0/24'

param keyVaultSecretNames = [
  'content-master-key'
  'altinn-pdp-maskinporten-key'
  'altinn-subscription-key'
  'foundry-openai-key'
  'foundry-claude-key'
]

var emailDomain = readEnvironmentVariable('ENTRA_EMAIL_DOMAIN', '')

param appEnv = {
  OPERATOR_ENTRA_GROUPS: readEnvironmentVariable('OPERATOR_ENTRA_GROUPS', '')
  MEMBER_ENTRA_GROUPS: readEnvironmentVariable('MEMBER_ENTRA_GROUPS', '')
  SERVICE_ENTRA_GROUPS: readEnvironmentVariable('SERVICE_ENTRA_GROUPS', '')
  SERVICE_ENTRA_CLIENT_IDS: readEnvironmentVariable('SERVICE_ENTRA_CLIENT_IDS', '')
  ENTRA_EMAIL_DOMAIN: empty(emailDomain) ? 'digdir.no' : emailDomain
  ACCESS_CONTACT: readEnvironmentVariable('ACCESS_CONTACT', '')
  FOUNDRY_OPENAI_BASE_URL: readEnvironmentVariable('FOUNDRY_OPENAI_BASE_URL', '')
  FOUNDRY_CLAUDE_BASE_URL: readEnvironmentVariable('FOUNDRY_CLAUDE_BASE_URL', '')
  LANGFUSE_BASE_URL: readEnvironmentVariable('LANGFUSE_BASE_URL', '')
  LANGFUSE_INSTANCE_RECEIVES_CONTENT: readEnvironmentVariable('LANGFUSE_INSTANCE_RECEIVES_CONTENT', 'false')
  // The sites whose cited PDFs the API serves in Dokumentvisning (ADR 0066, infra/README.md).
  GENAI_DOCUMENT_FILE_ORIGINS: 'https://kudos.dfo.no'
}

param ansattportenIssuer = readEnvironmentVariable('ANSATTPORTEN_ISSUER', '')
param altinnResource = 'urn:altinn:resource:digdir-genai-platform'
param altinnPdpUrl = readEnvironmentVariable('ALTINN_PDP_URL', '')
param altinnPdpMaskinportenClientId = readEnvironmentVariable('ALTINN_PDP_MASKINPORTEN_CLIENT_ID', '')
param maskinportenIssuer = readEnvironmentVariable('MASKINPORTEN_ISSUER', '')
param maskinportenTokenUrl = readEnvironmentVariable('MASKINPORTEN_TOKEN_URL', '')
param operatorSubjects = readEnvironmentVariable('OPERATOR_SUBJECTS', '')
param platformTenant = ''

param hostnames = {
  api: 'api.genki.digdir.cloud'
  portal: 'portal.genki.digdir.cloud'
  console: 'console.genki.digdir.cloud'
}
param customDomainsStage = readEnvironmentVariable('CUSTOM_DOMAINS_STAGE', 'none')
param createDnsZone = true
param dnsZoneName = 'genki.digdir.cloud'
// Being phased out: once the binder is on here, a new app gets its address by a claim at publish (ADR 0062).
param hostedHostnames = []

param alertsEnabled = true
param alertEmails = readEnvironmentVariable('ALERT_EMAILS', '')
param healthCheckFrequencySeconds = 300
