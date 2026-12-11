using '../main.bicep'

param environmentName = 'test'
param location = 'westeurope'
param postgresAdminGroupObjectId = readEnvironmentVariable('PG_ADMIN_GROUP_OBJECT_ID')
param postgresAdminGroupName = readEnvironmentVariable('PG_ADMIN_GROUP_NAME')
param deployPrincipalId = readEnvironmentVariable('DEPLOY_PRINCIPAL_ID', '')
param appIdentityIsPostgresAdmin = true
param postgresSkuName = 'Standard_B2s'
param postgresSkuTier = 'Burstable'
param postgresBackupRetentionDays = 35
param postgresMaintenanceWindow = { customWindow: 'Enabled', dayOfWeek: 0, startHour: 2, startMinute: 0 }
param backupsEnabled = true
param endpointsSubnetPrefix = '10.40.3.0/27'
// Off until someone with Owner or User Access Administrator turns them on (infra/README.md, "Backups").
param resourceLocksEnabled = false
param minReplicas = 1
param maxReplicas = 2
param workerRevisionsMode = 'Multiple'

// Test's own knowledge server (ADR 0042). Started at 8 GiB and 64 GB; moved to 32 GiB in November 2026 to keep the
// Kudos vector index (13.6 GB) in memory. Compute moves up or down with a short restart, the disk only grows.
// Autogrow took the disk to 128 GB in November 2026, and the template follows it, since Azure refuses a smaller size. Geo-redundant backup is set only when the server is created.
// The workflows pass an unset variable as an empty value, which the default does not cover.
var knowledgeStage = readEnvironmentVariable('KNOWLEDGE_SERVER_STAGE', '')
param knowledgeServerStage = empty(knowledgeStage) ? 'none' : knowledgeStage
param knowledgePostgresSkuName = 'Standard_E4ds_v5'
param knowledgePostgresSkuTier = 'MemoryOptimized'
param knowledgePostgresStorageSizeGB = 128
// P30 by hand for the Kudos fill on 2026-11-14 (issue 599), then P20 from measured load; see infra/README.md, "Disk tier".
param knowledgePostgresPerformanceTier = 'P20'
param knowledgePostgresVCores = 4
param knowledgePostgresBackupRetentionDays = 7
param knowledgePostgresGeoRedundantBackup = 'Disabled'
param knowledgePostgresHighAvailability = 'Disabled'
param knowledgeAddressPrefix = '10.43.0.0/24'

// The people source's secrets join only once its variables are set, so a deploy never names a secret not yet in Key Vault.
var altinnPeople = readEnvironmentVariable('ALTINN_PEOPLE_URL', '')
var altinnPeopleClient = readEnvironmentVariable('ALTINN_PEOPLE_MASKINPORTEN_CLIENT_ID', '')

param keyVaultSecretNames = concat(
  [
    'content-master-key'
    'altinn-pdp-maskinporten-key'
    'altinn-subscription-key'
    'foundry-openai-key'
    'foundry-claude-key'
    'langfuse-public-key'
    'langfuse-secret-key'
  ],
  empty(altinnPeople) ? [] : ['access-person-key-secret'],
  empty(altinnPeople) || empty(altinnPeopleClient) ? [] : ['altinn-people-maskinporten-key']
)

var emailDomain = readEnvironmentVariable('ENTRA_EMAIL_DOMAIN', '')

// An unset variable comes as an empty value here too.
var langfuseContent = readEnvironmentVariable('LANGFUSE_INSTANCE_RECEIVES_CONTENT', '')

param appEnv = {
  FOUNDRY_OPENAI_BASE_URL: readEnvironmentVariable('FOUNDRY_OPENAI_BASE_URL', '')
  FOUNDRY_CLAUDE_BASE_URL: readEnvironmentVariable('FOUNDRY_CLAUDE_BASE_URL', '')
  LANGFUSE_BASE_URL: 'https://langfuse.digdir.cloud'
  // True unless the variable is set: operators confirmed ADR 0011's conditions.
  LANGFUSE_INSTANCE_RECEIVES_CONTENT: empty(langfuseContent) ? 'true' : langfuseContent
  TRACES_ENDPOINT: readEnvironmentVariable('TRACES_ENDPOINT', '')
  TRACES_RESIDENCY: readEnvironmentVariable('TRACES_RESIDENCY', '')
  OPERATOR_ENTRA_GROUPS: readEnvironmentVariable('OPERATOR_ENTRA_GROUPS', '')
  MEMBER_ENTRA_GROUPS: readEnvironmentVariable('MEMBER_ENTRA_GROUPS', '')
  SERVICE_ENTRA_GROUPS: readEnvironmentVariable('SERVICE_ENTRA_GROUPS', '')
  SERVICE_ENTRA_CLIENT_IDS: readEnvironmentVariable('SERVICE_ENTRA_CLIENT_IDS', '')
  ENTRA_EMAIL_DOMAIN: empty(emailDomain) ? 'digdir.no' : emailDomain
  ACCESS_CONTACT: readEnvironmentVariable('ACCESS_CONTACT', '')
  OPERATOR_CLIENT_IDS: readEnvironmentVariable('OPERATOR_CLIENT_IDS', '')
  GATEWAY_USAGE_URL: 'https://api.aivar.no'
  GATEWAY_USAGE_APP_CLIENT_ID: '334f8fa1-437e-4b84-bceb-f320fb60f3ed'
  GATEWAY_USAGE_APP_TENANT: '008e560f-08af-4cec-a056-b35447503991'
  GATEWAY_USAGE_APP_SCOPE: 'api://3eca282e-8b4d-49d6-991f-79849dffd652/.default'
  // The sites whose cited PDFs the API serves in Dokumentvisning (ADR 0066, infra/README.md).
  GENAI_DOCUMENT_FILE_ORIGINS: 'https://kudos.dfo.no'
  // The demo-recorder workflow records what the console queues (ADR 0059).
  GENAI_DEMO_RECORDER: readEnvironmentVariable('DEMO_RECORDER_MODE', '') == 'job' ? 'job' : 'scheduled'
  DEMO_RECORDER_KEY_SHA256: readEnvironmentVariable('DEMO_RECORDER_KEY_SHA256', '')
}

// genki's one environment; the resource names stay genai-test-*.
param platformTier = 'test'
param lockdown = !productionLogin
param tracesEnvironment = 'test'
param testRunnerKeys = true

// Production Ansattporten turns lockdown off (docs/runbook.md, "Production Ansattporten").
var issuer = readEnvironmentVariable('ANSATTPORTEN_ISSUER', '')
var productionLogin = issuer == 'https://ansattporten.no'
var altinnPdp = readEnvironmentVariable('ALTINN_PDP_URL', '')
param ansattportenIssuer = !empty(issuer) && !productionLogin
  ? fail('ANSATTPORTEN_ISSUER must be https://ansattporten.no')
  : productionLogin && hostnamesStage != 'certificates'
      ? fail('production Ansattporten knows only login.apps.genki.digdir.cloud; set HOSTNAMES_STAGE=certificates first')
      : issuer
param altinnResource = 'urn:altinn:resource:digdir-genai-platform'
param altinnPdpUrl = !empty(altinnPdp) && altinnPdp != 'https://platform.altinn.no'
  ? fail('production Ansattporten lists organisations from production Altinn; set ALTINN_PDP_URL to https://platform.altinn.no or delete it')
  : altinnPdp
param altinnPdpMaskinportenClientId = readEnvironmentVariable('ALTINN_PDP_MASKINPORTEN_CLIENT_ID', '')
param maskinportenIssuer = readEnvironmentVariable('MASKINPORTEN_ISSUER', '')
param maskinportenTokenUrl = readEnvironmentVariable('MASKINPORTEN_TOKEN_URL', '')
param ansattportenSigningAlgorithms = readEnvironmentVariable('ANSATTPORTEN_SIGNING_ALGORITHMS', '')
param ansattportenRetireClassicalSignatures = readEnvironmentVariable('ANSATTPORTEN_RETIRE_CLASSICAL_SIGNATURES', '')
param maskinportenSigningAlgorithms = readEnvironmentVariable('MASKINPORTEN_SIGNING_ALGORITHMS', '')
param maskinportenRetireClassicalSignatures = readEnvironmentVariable('MASKINPORTEN_RETIRE_CLASSICAL_SIGNATURES', '')
param hostnameBinderSigningAlgorithms = readEnvironmentVariable('GENAI_HOSTNAME_BINDER_SIGNING_ALGORITHMS', '')
param hostnameBinderRetireClassicalSignatures = readEnvironmentVariable('GENAI_HOSTNAME_BINDER_RETIRE_CLASSICAL_SIGNATURES', '')
param demoRecorderSigningAlgorithms = readEnvironmentVariable('GENAI_DEMO_RECORDER_SIGNING_ALGORITHMS', '')
param demoRecorderRetireClassicalSignatures = readEnvironmentVariable('GENAI_DEMO_RECORDER_RETIRE_CLASSICAL_SIGNATURES', '')
param altinnPeopleUrl = altinnPeople
param altinnPeopleMaskinportenClientId = altinnPeopleClient
param altinnPeopleMaskinportenScope = readEnvironmentVariable('ALTINN_PEOPLE_MASKINPORTEN_SCOPE', '')
param operatorSubjects = readEnvironmentVariable('OPERATOR_SUBJECTS', '')
var platformOrgSet = readEnvironmentVariable('PLATFORM_TENANT', '')
var platformOrg = empty(platformOrgSet) ? '991825827' : platformOrgSet
param platformTenant = platformOrg

// The names moved to genki.digdir.cloud; those under genki-test.digdir.cloud stay bound and redirect (infra/README.md, "Moving to a new zone").
var stage = readEnvironmentVariable('HOSTNAMES_STAGE', '')
var hostnamesStage = empty(stage) ? 'none' : stage
param hostnames = {
  api: 'api.genki.digdir.cloud'
  portal: 'portal.genki.digdir.cloud'
  console: 'console.genki.digdir.cloud'
  assistant: 'assistant.genki.digdir.cloud'
}
param customDomainsStage = hostnamesStage
param existingCertificates = {}
param createDnsZone = true
param dnsZoneName = 'genki.digdir.cloud'
param previousDnsZoneName = 'genki-test.digdir.cloud'
param assistantHostEnabled = true
param assistantBffEnabled = true
param assistantHostnameStage = hostnamesStage
// Being phased out: a new app gets its address by a claim at publish (ADR 0062), not an entry here.
param hostedHostnames = [
  { subdomain: 'kunnskap', tenant: platformOrg, stage: hostnamesStage }
  // The assistant for the submissions to the new national AI strategy. Added after the move, so it has
  // no name under genki-test.digdir.cloud and its own stage.
  { subdomain: 'ki-strategi', tenant: platformOrg, stage: 'certificates', previousZone: false }
]
var blockStage = readEnvironmentVariable('BLOCK_ORIGIN_STAGE', '')
param blockOriginHostname = readEnvironmentVariable('BLOCK_ORIGIN_HOSTNAME', '')
param blockOriginStage = empty(blockStage) ? 'none' : blockStage
param blockOriginDnsZone = readEnvironmentVariable('BLOCK_ORIGIN_DNS_ZONE', '')
// genki's platform login client for hosted Clients without oidc (infra/README.md, "Platform login").
param platformLoginClientId = 'c0e4a5af-b2e1-4bba-9324-4caf55be8db5'
param platformLoginSecretName = 'platform-login-client-secret-prod'
param platformLoginStage = hostnamesStage
param hostnameBinderEnabled = readEnvironmentVariable('HOSTNAME_BINDER_ENABLED', 'true') != 'false'
param hostnameBinderAudience = readEnvironmentVariable('HOSTNAME_BINDER_AUDIENCE', '')

var recorderAudience = readEnvironmentVariable('DEMO_RECORDER_AUDIENCE', '')
param demoRecorderEnabled = readEnvironmentVariable('DEMO_RECORDER_JOB_ENABLED', '') == 'true'
param demoRecorderAudience = empty(recorderAudience) ? hostnameBinderAudience : recorderAudience
param demoRecorderSettings = {
  speechEndpoint: readEnvironmentVariable('DEMO_SPEECH_ENDPOINT', '')
  audioEndpoint: readEnvironmentVariable('DEMO_AUDIO_ENDPOINT', '')
  elevenLabsKeySecret: readEnvironmentVariable('DEMO_ELEVENLABS_KEY_SECRET_NAME', '')
  signInKeySecret: readEnvironmentVariable('DEMO_SIGN_IN_KEY_SECRET_NAME', '')
}

param alertsEnabled = true
param alertEmails = readEnvironmentVariable('ALERT_EMAILS', '')
param alertMailMaxSeverity = 1
param healthCheckFrequencySeconds = 300
// Off until the deploy identity may write a rule scoped to the subscription (infra/README.md, "Backups").
param serviceHealthAlertEnabled = false
param infraBudgetAmount = 5000
param modelsBudgetAmount = 8000
// Empty until the deploy identity has Cost Management Contributor on rg-genki-test-swc (infra/README.md, "Backups").
param modelsBudgetResourceGroup = ''
