targetScope = 'resourceGroup'

@allowed(['test'])
param environmentName string
param namePrefix string = 'genai'
param location string = resourceGroup().location
param tags object = {}

@description('Container images by digest, e.g. <registry>.azurecr.io/genai-api@sha256:...')
param apiImage string = 'mcr.microsoft.com/k8se/quickstart:latest'
param workerImage string = 'mcr.microsoft.com/k8se/quickstart:latest'
param appsImage string = 'mcr.microsoft.com/k8se/quickstart:latest'
param doclingImage string = 'mcr.microsoft.com/k8se/quickstart:latest'
param recorderImage string = 'mcr.microsoft.com/k8se/quickstart:latest'
param appVersion string = 'bootstrap'
@description('The worker\'s APP_VERSION; empty means appVersion.')
param workerVersion string = ''
@description('The deploy\'s candidate step (issue 947): writes the API and the infrastructure only. Every app and job that runs another image than apiImage keeps the image and the settings it runs with.')
param candidate bool = false

@description('API revisions (deploy.yml): the new one\'s suffix, the one users get, and the one before it. Empty live: one revision.')
param apiRevisionSuffix string = ''
param apiLiveRevision string = ''
param apiPreviousRevision string = ''

@description('false: deploy the identities and the container apps only, and read the network, registry, vault, storage and servers as they are. deploy.yml passes false when infraFingerprint matches the last full deploy.')
param deployInfrastructure bool = true

@description('Apply the Postgres servers and administrators. Deploys skip them when their template, settings and dependencies match the last successful database apply; manual infra applies them by default.')
param deployDatabases bool = true
param databaseFingerprint string = ''

@description('A hash of the compiled template and this environment\'s settings (deploy.yml, infra.yml), kept in the outputs to tell whether the infrastructure changed since.')
param infraFingerprint string = ''

@description('Plain settings for the api and worker, e.g. FOUNDRY_OPENAI_BASE_URL, LANGFUSE_BASE_URL.')
param appEnv object = {}

@description('The platform tier the apps run as (GENAI_ENV, and the console\'s environment label), apart from the resource names: only test turns on the test-tier exceptions.')
@allowed(['test', 'prod', 'production'])
param platformTier string = environmentName

@description('Locks the environment (GENAI_LOCKDOWN, ADR 0033).')
param lockdown bool = false

@description('The environment genki\'s own traces are tagged with (TRACES_ENVIRONMENT). Empty: none.')
param tracesEnvironment string = ''

@description('Lets an operator give the post-deploy smoke test a test-runner key (GENAI_TEST_RUNNER_KEYS, ADR 0033).')
param testRunnerKeys bool = false

@description('Ansattporten issuer for people. Required outside development mode.')
param ansattportenIssuer string = ''
param ansattportenJwksUri string = ''
param apiAudience string = 'digdir:genai'
param altinnResource string = 'urn:altinn:resource:digdir-genai-platform'

@description('Altinn decision point. Required outside development mode.')
param altinnPdpUrl string = ''
param altinnPdpMaskinportenClientId string = ''
param maskinportenIssuer string = ''
param maskinportenJwksUri string = ''
param maskinportenTokenUrl string = ''
param maskinportenRequiredScope string = ''

@description('JWS algorithms accepted per issuer, and RS256 retired for it (ADR 0008). Empty keeps the API default.')
param ansattportenSigningAlgorithms string = ''
@allowed(['', 'true', 'false'])
param ansattportenRetireClassicalSignatures string = ''
param maskinportenSigningAlgorithms string = ''
@allowed(['', 'true', 'false'])
param maskinportenRetireClassicalSignatures string = ''
param hostnameBinderSigningAlgorithms string = ''
@allowed(['', 'true', 'false'])
param hostnameBinderRetireClassicalSignatures string = ''
param demoRecorderSigningAlgorithms string = ''
@allowed(['', 'true', 'false'])
param demoRecorderRetireClassicalSignatures string = ''

@description('Altinn access management for the Tilgang people list (ADR 0060). Empty leaves it off.')
param altinnPeopleUrl string = ''
param altinnPeopleMaskinportenClientId string = ''
param altinnPeopleMaskinportenScope string = ''

@description('Comma-separated person identifiers that get the operator role.')
param operatorSubjects string = ''

@description('Organisation number that plays Digdir: owns the seeded services, shared services and platform tasks. Empty means Digdir.')
param platformTenant string = ''

@description('Custom hostnames: api, portal, console, and assistant for the assistant host. Empty strings use the generated Container Apps hostnames. Other keys are ignored.')
param hostnames object = { api: '', portal: '', console: '', assistant: '' }

@description('none: no custom domains. hostnames: add them without certificates (DNS must exist). certificates: managed certificates, run after hostnames.')
@allowed(['none', 'hostnames', 'certificates'])
param customDomainsStage string = 'none'

@description('Managed certificates that already exist in the environment, by app (api, portal, console). The certificates stage binds these instead of creating its own.')
param existingCertificates object = {}

@description('Create an Azure DNS zone for the hostnames, with the CNAME and validation records. Delegate it from the parent zone.')
param createDnsZone bool = false
param dnsZoneName string = ''

@description('The zone the names were under before dnsZoneName. Its names stay bound with their certificates, and each answers 301 to its new name once that has a certificate, the API excepted (infra/README.md, "Moving to a new zone").')
param previousDnsZoneName string = ''

@description('The block origin\'s hostname (ADR 0069), on a registrable domain of its own: never under digdir.cloud, genki\'s zones or a hosted hostname. Bound on the API app. Empty: code blocks stay off.')
param blockOriginHostname string = ''

@description('The block origin\'s stage, as customDomainsStage. Only at certificates do the API, the portal and the assistant host get GENAI_BLOCK_ORIGIN, so code blocks turn on once the name has its certificate.')
@allowed(['none', 'hostnames', 'certificates'])
param blockOriginStage string = 'none'

@description('Creates an Azure DNS zone of this name with the block origin\'s CNAME and asuid TXT, to delegate from the registrar. Empty: write the records from the output blockOrigin.dnsRecords where the domain is hosted.')
param blockOriginDnsZone string = ''

@description('Key Vault secret names the api reads. Each becomes an env var and resolves as secret://env/<name>.')
param keyVaultSecretNames array = []
param keyVaultPublicNetworkAccess string = 'Enabled'

@description('Object id of the key age workflow\'s identity, which gets Key Vault Reader on genki\'s vault (infra/key-classes.json). Empty: none.')
param keyAgeReaderPrincipalId string = ''

@description('Object id of the principal that runs deployments; gets AcrPush. Empty to skip.')
param deployPrincipalId string = ''

param postgresAdminGroupObjectId string
param postgresAdminGroupName string
param appIdentityIsPostgresAdmin bool = false
param postgresVersion string = '17'
param postgresSkuName string = 'Standard_B1ms'
param postgresSkuTier string = 'Burstable'
param postgresStorageSizeGB int = 32
@description('The platform server\'s current disk size in GB, read at deploy time so autogrow never shrinks it; 0 when the server does not exist yet.')
param postgresCurrentStorageGB int = 0

@minValue(7)
@maxValue(35)
param postgresBackupRetentionDays int = 7

@description('Copies backups to the paired region. Azure sets this only when the server is created.')
@allowed(['Enabled', 'Disabled'])
param postgresGeoRedundantBackup string = 'Disabled'

@allowed(['Disabled', 'SameZone', 'ZoneRedundant'])
param postgresHighAvailability string = 'Disabled'

@description('The platform server\'s maintenance window in UTC: { customWindow: \'Enabled\', dayOfWeek (0 is Sunday), startHour, startMinute }. The default is Azure\'s own choice of time.')
param postgresMaintenanceWindow object = { customWindow: 'Disabled', dayOfWeek: 0, startHour: 0, startMinute: 0 }

@description('CanNotDelete locks on the platform server, the storage accounts and Key Vault. Writing a lock takes Owner or User Access Administrator, which the deploy identity does not have (infra/README.md, "Backups").')
param resourceLocksEnabled bool = false

@description('A daily backup of the file share in a Recovery Services vault, and a nightly copy of the platform database in a storage account of its own (docs/runbook.md, "Backups").')
param backupsEnabled bool = false

@description('The image the nightly copy runs pg_dump in, by digest, at postgresVersion\'s major version.')
param pgDumpImage string = 'docker.io/library/postgres:17.12-bookworm@sha256:837bed18782820fe967067cb5328b02b0d9992c1be9a37ee0c9c492cfc03af3b'

@description('true once the copies\' immutability policy is locked by hand (docs/runbook.md, "Backups").')
param platformBackupImmutabilityLocked bool = false

@description('When the nightly copy runs, as cron in UTC.')
param platformBackupSchedule string = '30 1 * * *'

param addressPrefix string = '10.40.0.0/16'
param appsSubnetPrefix string = '10.40.0.0/23'
param postgresSubnetPrefix string = '10.40.2.0/24'
@description('A subnet for private endpoints, which backupsEnabled needs; empty for none.')
param endpointsSubnetPrefix string = ''

@description('none: nothing of the knowledge server. server: the server, its network, the knowledge identities and the principals job. apps: also the API and worker settings for it.')
@allowed(['none', 'server', 'apps'])
param knowledgeServerStage string = 'none'

@description('The knowledge database on this environment\'s knowledge server.')
param knowledgeDatabaseName string = 'genai_knowledge'
param knowledgePostgresSkuName string = 'Standard_D2ds_v5'
param knowledgePostgresSkuTier string = 'GeneralPurpose'
param knowledgePostgresStorageSizeGB int = 64
@description('The knowledge server\'s current disk size in GB, read at deploy time so autogrow never shrinks it; 0 when the server does not exist yet.')
param knowledgeCurrentStorageGB int = 0

@description('The knowledge disk\'s performance tier, such as P30; empty sends none. See infra/README.md, "Disk tier".')
param knowledgePostgresPerformanceTier string = ''

@description('The vCores of knowledgePostgresSkuName, for the worker (KNOWLEDGE_VCORES).')
param knowledgePostgresVCores int = 2

@minValue(7)
@maxValue(35)
param knowledgePostgresBackupRetentionDays int = 7

@description('Azure sets this only when the server is created.')
@allowed(['Enabled', 'Disabled'])
param knowledgePostgresGeoRedundantBackup string = 'Disabled'

@allowed(['Disabled', 'SameZone', 'ZoneRedundant'])
param knowledgePostgresHighAvailability string = 'Disabled'

@description('The knowledge server\'s own network, peered with this environment\'s.')
param knowledgeAddressPrefix string = '10.42.0.0/24'

param logRetentionInDays int = 30

@description('Alert rules, the API availability test and the action group. See docs/runbook.md.')
param alertsEnabled bool = false

@description('Email addresses for alerts, comma separated. Empty means alerts fire without notifying anyone.')
param alertEmails string = ''

@description('How often the availability test calls /health, in seconds.')
@allowed([300, 900])
param healthCheckFrequencySeconds int = 300

param alertThresholds object = {
  errorRatePercent: 5
  errorRateMinRequests: 100
  errorMinFailures: 10
  latencySeconds: 5
  latencyMinRequests: 100
  modelFailures: 5
  queueWaitMinutes: 30
  workerFailures: 3
  altinnFailures: 3
  loginKeyFailures: 1
  doclingKills: 3
}

param alertMailMaxSeverity int = 4

@description('Deploys the generic assistant host (ADR 0061) in its own environment, with its own identity and Key Vault (ADR 0062).')
param assistantHostEnabled bool = false
@description('A Service Health alert for the services genki uses. Its rule is scoped to the subscription, where the deploy identity has no role (infra/README.md, "Backups").')
param serviceHealthAlertEnabled bool = false

@description('Monthly budgets in the billing currency, notifying the alerts\' action group: infra on this resource group, models on modelsBudgetResourceGroup. 0 or empty: none.')
param infraBudgetAmount int = 0
param modelsBudgetAmount int = 0
@description('The resource group the models run in. The deploy identity needs Cost Management Contributor there.')
param modelsBudgetResourceGroup string = ''
@description('The first of a month; Azure refuses to change a budget\'s start later.')
param budgetStartDate string = '2026-11-01'

@description('Turns on the BFF for the assistant host (ADR 0061): put the same genai-proxy-key in genki\'s and the host\'s Key Vault first.')
param assistantBffEnabled bool = false

@description('The stage of hostnames.assistant on the assistant host, as customDomainsStage: none, hostnames or certificates. A new host starts at none, since Azure binds a name only once its DNS points at the host.')
@allowed(['none', 'hostnames', 'certificates'])
param assistantHostnameStage string = customDomainsStage

@description('genki\'s own Ansattporten client that the portal, console and a hosted Client without oidc log in through (ADR 0061). Empty turns the platform login off, and the portal and console cannot sign in.')
param platformLoginClientId string = ''

@description('The Key Vault secret in genki\'s vault that holds the platform login client\'s secret, so a change of client is a parameter change.')
param platformLoginSecretName string = 'platform-login-client-secret'

@description('The stage of login.apps.<dnsZoneName>, the platform login\'s host on the assistant host, as customDomainsStage.')
@allowed(['none', 'hostnames', 'certificates'])
param platformLoginStage string = 'none'

@description('Hostnames the assistant host serves, each { hostname or subdomain, tenant, stage, apex?, previousZone? }: a subdomain becomes <subdomain>.apps.<dnsZoneName>, stage as customDomainsStage, apex for a zone apex, previousZone false for a subdomain added after the move from previousDnsZoneName, which then has no name there to keep bound. See infra/README.md, "Hosted hostnames".')
param hostedHostnames array = []

@description('The hostname binder job, its identity and the apps.<dnsZoneName> zone it writes (ADR 0062, "Later: self-service claims"). Needs assistantHostEnabled and an existing host app; its role and policy are infra/hostname-binder-access.bicep, applied by an owner.')
param hostnameBinderEnabled bool = false

@description('The Entra audience the binder asks a token for and the API accepts from it, api://<client id> of genki\'s API app registration.')
param hostnameBinderAudience string = ''

@description('Passes the host app\'s current custom domains through each deploy, so the binder\'s stay bound. Follows hostnameBinderEnabled; keep it true after turning the binder off, or the next deploy unbinds them. Needs the host app to exist.')
param keepBoundDomains bool = hostnameBinderEnabled

@description('The most hostnames the assistant host app takes from self-service claims. 0 leaves the API\'s default.')
param hostnameLimit int = 0

@description('The demo recorder job in genki\'s environment, its identity, and the API\'s trust in that identity (ADR 0059). The job is deployed once demoRecorderAudience is set; the API starts it only with GENAI_DEMO_RECORDER=job and the start role from infra/demo-recorder-access.bicep, applied by an owner.')
param demoRecorderEnabled bool = false

@description('The Entra audience the recorder asks a token for and the API accepts from it, api://<client id> of genki\'s API app registration.')
param demoRecorderAudience string = ''

@description('The recorder\'s speechEndpoint and audioEndpoint, and the names of the Key Vault secrets it may read: elevenLabsKeySecret and signInKeySecret. Each must exist before the deploy that names it. Empty values leave each off.')
param demoRecorderSettings object = {}

@description('The block preview renderer (ADR 0073): an app with internal ingress only that draws a design element as a PNG with scripts off and no network. Needs blockPreviewImage and the Key Vault secret blockPreviewTokenSecretName before the deploy that turns it on; the API alone gets the same secret.')
param blockPreviewEnabled bool = false

@description('The block-preview target of the Dockerfile.')
param blockPreviewImage string = ''

@description('The Key Vault secret both the renderer and the API read the renderer token from, at least 32 characters.')
param blockPreviewTokenSecretName string = 'genai-block-preview-token'

param minReplicas int = 1
param maxReplicas int = 3
@description('Most connections each of an API replica\'s two pools opens to the platform database (DATABASE_POOL_MAX).')
@minValue(3)
param apiDatabasePoolMax int = 10
@description('Most connections each of the worker\'s two pools opens to the platform database (DATABASE_POOL_MAX).')
@minValue(3)
param workerDatabasePoolMax int = 10
@description('Multiple lets the deploy stop the old worker revision before the new one starts (scripts/worker-revisions.sh).')
@allowed(['Single', 'Multiple'])
param workerRevisionsMode string = 'Single'
@description('The API\'s cores and memory a replica.')
param cpu string = '0.5'
param memory string = '1Gi'
@description('The worker\'s cores and memory, apart from the API: a Kudos listing ran out of 1 GiB (issue 338).')
param workerCpu string = '2'
@description('In whole Gi: the worker\'s heap is three quarters of it.')
param workerMemory string = '4Gi'

var postgresConnections = loadJsonContent('postgres-connections.json')
var baseName = '${namePrefix}-${environmentName}'
var assignedNames = filter(hostedHostnames, h => !empty(h.?subdomain ?? ''))
var hostedNames = map(hostedHostnames, h => union(h, {
  hostname: toLower(empty(h.?subdomain ?? '') ? h.hostname : '${h.subdomain}.apps.${dnsZoneName}')
}))
var assistantNames = empty(hostnames.?assistant ?? '') || empty(platformTenant)
  ? []
  : [{ hostname: toLower(hostnames.assistant), tenant: platformTenant, stage: assistantHostnameStage }]
var servedNames = concat(hostedNames, assistantNames)
var platformLoginOn = assistantHostEnabled && assistantBffEnabled && !empty(platformLoginClientId) && !empty(dnsZoneName)
var platformLoginHostname = platformLoginOn ? 'login.apps.${dnsZoneName}' : ''
var zoneSuffix = '.${dnsZoneName}'
var previousOn = !empty(previousDnsZoneName) && !empty(dnsZoneName) && previousDnsZoneName != dnsZoneName
var previousHostnames = toObject(
  filter(items(hostnames), h => previousOn && endsWith(toLower(h.value), zoneSuffix)),
  h => h.key,
  h => '${substring(toLower(h.value), 0, length(h.value) - length(zoneSuffix))}.${toLower(previousDnsZoneName)}'
)
var liveHostnames = toObject(
  items(hostnames),
  h => h.key,
  h => contains(previousHostnames, h.key) && (h.key == 'assistant' ? assistantHostnameStage : customDomainsStage) != 'certificates'
    ? previousHostnames[h.key]
    : toLower(h.value)
)
var previousLogin = previousOn && platformLoginOn ? 'login.apps.${toLower(previousDnsZoneName)}' : ''
var liveLoginHostname = !empty(previousLogin) && platformLoginStage != 'certificates' ? previousLogin : platformLoginHostname
var appOrigins = filter(
  map(['portal', 'console'], app => empty(liveHostnames[?app] ?? '') ? '' : '${app}=https://${liveHostnames[app]}'),
  entry => !empty(entry)
)
var loginNames = platformLoginOn ? [{ hostname: platformLoginHostname, tenant: '', stage: platformLoginStage }] : []
var previousServed = previousOn
  ? concat(
      // A subdomain added after the move never had a name in the old zone: no records, no certificate.
      map(filter(assignedNames, h => h.?previousZone ?? true), h => {
        hostname: toLower('${h.subdomain}.apps.${previousDnsZoneName}')
        tenant: h.tenant
        next: toLower('${h.subdomain}.apps.${dnsZoneName}')
        nextStage: h.stage
      }),
      empty(assistantNames) || !contains(previousHostnames, 'assistant')
        ? []
        : [{ hostname: previousHostnames.assistant, tenant: platformTenant, next: toLower(hostnames.assistant), nextStage: assistantHostnameStage }]
    )
  : []
var previousLoginNames = empty(previousLogin)
  ? []
  : [{ hostname: previousLogin, tenant: '', next: platformLoginHostname, nextStage: platformLoginStage }]
var previousHosted = map(concat(previousServed, previousLoginNames), h => { hostname: h.hostname, tenant: h.tenant, stage: 'certificates' })
var hostRedirects = join(
  map(filter(concat(previousServed, previousLoginNames), h => h.nextStage == 'certificates'), h => '${h.hostname}=${h.next}'),
  ','
)
var allServedNames = concat(servedNames, map(previousServed, h => { hostname: h.hostname, tenant: h.tenant }))
var binderOn = assistantHostEnabled && hostnameBinderEnabled
var keptOn = assistantHostEnabled && keepBoundDomains
var binderJobOn = binderOn && !empty(hostnameBinderAudience)
var blockPreviewOn = blockPreviewEnabled && !empty(blockPreviewImage)
var recorderOn = demoRecorderEnabled
var recorderJobOn = recorderOn && !empty(demoRecorderAudience)
var recorderJobId = resourceId('Microsoft.App/jobs', '${baseName}-demo-recorder')
var suffix = uniqueString(resourceGroup().id)
var blockHost = toLower(blockOriginHostname)
var blockTaken = filter(
  concat(['digdir.cloud', 'azurecontainerapps.io'], empty(dnsZoneName) ? [] : [toLower(dnsZoneName)], empty(previousDnsZoneName) ? [] : [toLower(previousDnsZoneName)], map(allServedNames, h => h.hostname)),
  domain => blockHost == domain || endsWith(blockHost, '.${domain}')
)
var blockZone = toLower(blockOriginDnsZone)
var blockOriginName = empty(blockHost)
  ? (blockOriginStage != 'none' ? fail('blockOriginStage needs blockOriginHostname') : '')
  : !empty(blockTaken)
      ? fail('blockOriginHostname must be on a site of its own, not under ${blockTaken[0]}')
      : !empty(blockZone) && !endsWith(blockHost, '.${blockZone}')
          ? fail('blockOriginHostname must be a name under blockOriginDnsZone, not its apex')
          : blockHost
var blockOrigin = !empty(blockOriginName) && blockOriginStage == 'certificates' ? 'https://${blockOriginName}' : ''
var allTags = union(tags, { system: 'genki', environment: environmentName })
var postgresServerName = '${baseName}-pg-${suffix}'
var registryName = take('${namePrefix}${environmentName}${suffix}', 50)
var vaultName = take('${baseName}-kv-${suffix}', 24)
var storageName = take('${namePrefix}${environmentName}data${suffix}', 24)
var infra = deployInfrastructure
var platformBackupStorageName = take('${namePrefix}${environmentName}bak${suffix}', 24)
var platformBackupContainer = 'platform'
var platformDatabase = 'genai'
var outboundIpName = '${baseName}-outbound-ip'

// Read only behind `infra ?`, as is every infrastructure module's output (infra/README.md, "Deploys that skip the infrastructure").
resource existingRegistry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: registryName
}
resource existingVault 'Microsoft.KeyVault/vaults@2024-11-01' existing = {
  name: vaultName
}
resource existingStorage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: storageName
}
resource existingPostgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: postgresServerName
}
resource existingOutboundIp 'Microsoft.Network/publicIPAddresses@2024-10-01' existing = {
  name: outboundIpName
}

resource appIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${baseName}-api-id'
  location: location
  tags: allTags
}

resource sweepWriterIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${baseName}-sweep-writer-id'
  location: location
  tags: allTags
}

resource sweepWriterTrust 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: sweepWriterIdentity
  name: 'github-main'
  properties: {
    issuer: 'https://token.actions.githubusercontent.com'
    subject: 'repo:digdir@51157288/genki@1411915404:ref:refs/heads/main'
    audiences: ['api://AzureADTokenExchange']
  }
}

resource binderIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (binderOn) {
  name: '${baseName}-binder-id'
  location: location
  tags: allTags
}

resource recorderIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (recorderOn) {
  name: '${baseName}-recorder-id'
  location: location
  tags: allTags
}

resource existingHost 'Microsoft.App/containerApps@2025-02-02-preview' existing = {
  name: '${baseName}-assistant'
}

resource existingHostedEnv 'Microsoft.App/managedEnvironments@2025-02-02-preview' existing = {
  name: '${baseName}-hosted-env'
}

resource backupIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (backupsEnabled) {
  name: '${baseName}-backup-id'
  location: location
  tags: allTags
}

module network 'modules/network.bicep' = if (infra) {
  name: 'network'
  params: {
    name: '${baseName}-vnet'
    location: location
    tags: allTags
    addressPrefix: addressPrefix
    appsSubnetPrefix: appsSubnetPrefix
    postgresSubnetPrefix: postgresSubnetPrefix
    endpointsSubnetPrefix: endpointsSubnetPrefix
    postgresServerName: postgresServerName
    natGatewayName: '${baseName}-nat'
    outboundIpName: outboundIpName
  }
}

module monitoring 'modules/monitoring.bicep' = if (infra) {
  name: 'monitoring'
  params: {
    name: baseName
    location: location
    tags: allTags
    retentionInDays: logRetentionInDays
  }
}

module registry 'modules/registry.bicep' = if (infra) {
  name: 'registry'
  params: {
    name: registryName
    location: location
    tags: allTags
    pullPrincipalId: appIdentity.properties.principalId
    pushPrincipalId: deployPrincipalId
  }
}

module vault 'modules/keyvault.bicep' = if (infra) {
  name: 'keyvault'
  params: {
    name: vaultName
    location: location
    tags: allTags
    readerPrincipalId: appIdentity.properties.principalId
    publicNetworkAccess: keyVaultPublicNetworkAccess
    metadataReaderPrincipalId: keyAgeReaderPrincipalId
  }
}

module postgres 'modules/postgres.bicep' = if (infra && deployDatabases) {
  name: 'postgres'
  params: {
    name: postgresServerName
    location: location
    tags: allTags
    version: postgresVersion
    skuName: postgresSkuName
    skuTier: postgresSkuTier
    storageSizeGB: postgresStorageSizeGB
    currentStorageSizeGB: postgresCurrentStorageGB
    backupRetentionDays: postgresBackupRetentionDays
    geoRedundantBackup: postgresGeoRedundantBackup
    highAvailability: postgresHighAvailability
    maintenanceWindow: postgresMaintenanceWindow
    maxConnections: postgresConnections.maxConnections[postgresSkuName]
    sslMinProtocolVersion: 'TLSv1.3'
    databaseNames: [platformDatabase]
    delegatedSubnetId: infra ? network!.outputs.postgresSubnetId : ''
    privateDnsZoneId: infra ? network!.outputs.postgresDnsZoneId : ''
    adminGroupObjectId: postgresAdminGroupObjectId
    adminGroupName: postgresAdminGroupName
    identityAdmins: appIdentityIsPostgresAdmin
      ? [{ principalId: appIdentity.properties.principalId, name: appIdentity.name }]
      : []
  }
}

// The knowledge server (ADR 0042): one per environment, set up as the platform server is, in a network of its own
// peered with the environment's. A server cannot move network once made, so a network peered with it later
// reaches the knowledge server and not the environment's network.
var knowledgeOn = knowledgeServerStage != 'none'
var knowledgeServerName = '${baseName}-knowledge-${suffix}'
var knowledgeVnetName = '${baseName}-knowledge-vnet'
// Azure evaluates the reference functions of a resource it does not deploy, and fails on one that does not exist, so
// each read of a knowledge resource's outputs or properties sits behind `knowledgeOn ?`, even in a conditional module
// (Bicep: conditional deployment, runtime functions).

resource knowledgeApiIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (knowledgeOn) {
  name: '${baseName}-knowledge-api-id'
  location: location
  tags: allTags
}

resource knowledgeWorkerIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (knowledgeOn) {
  name: '${baseName}-knowledge-worker-id'
  location: location
  tags: allTags
}

resource knowledgeAdminIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (knowledgeOn) {
  name: '${baseName}-knowledge-admin-id'
  location: location
  tags: allTags
}

module knowledgeNetwork 'modules/knowledge-network.bicep' = if (knowledgeOn && infra) {
  name: 'knowledge-network'
  params: {
    name: knowledgeVnetName
    location: location
    tags: allTags
    addressPrefix: knowledgeAddressPrefix
    serverName: knowledgeServerName
    environmentVnetId: infra ? network!.outputs.vnetId : ''
  }
}

// The environment's side of the peering.
module knowledgePeering 'modules/peering.bicep' = if (knowledgeOn && infra) {
  name: 'knowledge-peering'
  params: {
    vnetName: '${baseName}-vnet'
    name: 'to-${knowledgeVnetName}'
    remoteVnetId: knowledgeOn && infra ? knowledgeNetwork!.outputs.vnetId : ''
  }
}

module knowledgePostgres 'modules/postgres.bicep' = if (knowledgeOn && infra && deployDatabases) {
  name: 'knowledge-postgres'
  params: {
    name: knowledgeServerName
    location: location
    tags: allTags
    version: postgresVersion
    skuName: knowledgePostgresSkuName
    skuTier: knowledgePostgresSkuTier
    storageSizeGB: knowledgePostgresStorageSizeGB
    currentStorageSizeGB: knowledgeCurrentStorageGB
    performanceTier: knowledgePostgresPerformanceTier
    backupRetentionDays: knowledgePostgresBackupRetentionDays
    geoRedundantBackup: knowledgePostgresGeoRedundantBackup
    highAvailability: knowledgePostgresHighAvailability
    databaseNames: [knowledgeDatabaseName]
    delegatedSubnetId: knowledgeOn && infra ? knowledgeNetwork!.outputs.subnetId : ''
    privateDnsZoneId: knowledgeOn && infra ? knowledgeNetwork!.outputs.dnsZoneId : ''
    adminGroupObjectId: postgresAdminGroupObjectId
    adminGroupName: postgresAdminGroupName
    identityAdmins: knowledgeOn
      ? [{ principalId: knowledgeAdminIdentity!.properties.principalId, name: knowledgeAdminIdentity!.name }]
      : []
    extensions: 'VECTOR,PG_PREWARM'
    sharedPreloadLibraries: 'pg_stat_statements,pg_prewarm'
  }
}

resource existingKnowledgePostgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: knowledgeServerName
}

var knowledgeHost = !knowledgeOn
  ? ''
  : infra && deployDatabases ? knowledgePostgres!.outputs.fqdn : existingKnowledgePostgres.properties.fullyQualifiedDomainName

// The principals job: makes the two logins by object id and sets up the database, as the knowledge admin.
var knowledgeSetup = knowledgeOn
  ? {
      host: knowledgeHost
      admin: { id: knowledgeAdminIdentity!.id, clientId: knowledgeAdminIdentity!.properties.clientId }
      args: [
        '--principals'
        '--admin-user'
        knowledgeAdminIdentity!.name
        '--database'
        knowledgeDatabaseName
        '--api-login'
        knowledgeApiIdentity!.name
        '--api-object-id'
        knowledgeApiIdentity!.properties.principalId
        '--worker-login'
        knowledgeWorkerIdentity!.name
        '--worker-object-id'
        knowledgeWorkerIdentity!.properties.principalId
      ]
    }
  : {}

module storage 'modules/storage.bicep' = if (infra) {
  name: 'storage'
  params: {
    name: storageName
    location: location
    tags: allTags
    conversionsWriterPrincipalId: knowledgeOn ? knowledgeWorkerIdentity!.properties.principalId : ''
    securitySweepWriterPrincipalId: sweepWriterIdentity.properties.principalId
  }
}

module filesBackup 'modules/files-backup.bicep' = if (backupsEnabled && infra) {
  name: 'files-backup'
  params: {
    name: '${baseName}-files-rsv'
    location: location
    tags: allTags
    storageAccountName: storageName
    shareName: infra ? storage!.outputs.shareName : 'data'
  }
}

module platformBackup 'modules/platform-backup.bicep' = if (backupsEnabled && infra) {
  name: 'platform-backup'
  params: {
    name: platformBackupStorageName
    location: location
    tags: allTags
    writerPrincipalId: backupsEnabled ? backupIdentity!.properties.principalId : ''
    containerName: platformBackupContainer
    vnetId: infra ? network!.outputs.vnetId : ''
    endpointsSubnetId: infra ? network!.outputs.endpointsSubnetId : ''
    immutabilityLocked: platformBackupImmutabilityLocked
  }
}

module apps 'modules/containerapps.bicep' = {
  name: 'containerapps'
  params: {
    name: baseName
    location: location
    tags: allTags
    appsSubnetId: infra
      ? network!.outputs.appsSubnetId
      : resourceId('Microsoft.Network/virtualNetworks/subnets', '${baseName}-vnet', 'apps')
    workspaceId: infra
      ? monitoring!.outputs.workspaceId
      : resourceId('Microsoft.OperationalInsights/workspaces', '${baseName}-logs')
    insightsName: infra ? monitoring!.outputs.insightsName : '${baseName}-insights'
    identityId: appIdentity.id
    identityClientId: appIdentity.properties.clientId
    identityName: appIdentity.name
    registryServer: infra ? registry!.outputs.loginServer : existingRegistry.properties.loginServer
    keyVaultUri: infra ? vault!.outputs.uri : existingVault.properties.vaultUri
    keyVaultSecretNames: keyVaultSecretNames
    bffProxyKey: assistantHostEnabled && assistantBffEnabled
    platformLoginSecret: platformLoginOn
    platformLoginSecretName: platformLoginSecretName
    platformAppsBff: platformLoginOn
    apiImage: apiImage
    apiRevisionSuffix: apiRevisionSuffix
    apiLiveRevision: apiLiveRevision
    apiPreviousRevision: apiPreviousRevision
    workerImage: workerImage
    appsImage: appsImage
    doclingImage: doclingImage
    appVersion: appVersion
    workerVersion: workerVersion
    candidate: candidate
    platformTier: platformTier
    blockPreviewTokenSecretName: blockPreviewOn ? blockPreviewTokenSecretName : ''
    blockPreviewUrl: blockPreviewOn ? 'http://${baseName}-block-preview' : ''
    appEnv: union(appEnv, {
      GENAI_LOCKDOWN: lockdown ? 'true' : ''
      TRACES_ENVIRONMENT: tracesEnvironment
      GENAI_TEST_RUNNER_KEYS: testRunnerKeys ? 'true' : ''
    })
    identityEnv: {
      ANSATTPORTEN_ISSUER: ansattportenIssuer
      ANSATTPORTEN_JWKS_URI: ansattportenJwksUri
      API_AUDIENCE: apiAudience
      ALTINN_RESOURCE: altinnResource
      ALTINN_PDP_URL: altinnPdpUrl
      ALTINN_PDP_MASKINPORTEN_CLIENT_ID: altinnPdpMaskinportenClientId
      MASKINPORTEN_ISSUER: maskinportenIssuer
      MASKINPORTEN_JWKS_URI: maskinportenJwksUri
      MASKINPORTEN_TOKEN_URL: maskinportenTokenUrl
      MASKINPORTEN_REQUIRED_SCOPE: maskinportenRequiredScope
      ANSATTPORTEN_SIGNING_ALGORITHMS: ansattportenSigningAlgorithms
      ANSATTPORTEN_RETIRE_CLASSICAL_SIGNATURES: ansattportenRetireClassicalSignatures
      MASKINPORTEN_SIGNING_ALGORITHMS: maskinportenSigningAlgorithms
      MASKINPORTEN_RETIRE_CLASSICAL_SIGNATURES: maskinportenRetireClassicalSignatures
      ALTINN_PEOPLE_URL: altinnPeopleUrl
      ALTINN_PEOPLE_MASKINPORTEN_CLIENT_ID: altinnPeopleMaskinportenClientId
      ALTINN_PEOPLE_MASKINPORTEN_SCOPE: altinnPeopleMaskinportenScope
      OPERATOR_SUBJECTS: operatorSubjects
      PLATFORM_TENANT: platformTenant
      GENAI_HOSTED_HOSTNAMES: join(map(allServedNames, h => '${h.hostname}=${h.tenant}'), ',')
      GENAI_HOSTED_HOSTNAME_STAGES: join(map(concat(servedNames, previousHosted), h => '${h.hostname}=${h.stage}'), ',')
      GENAI_ASSISTANT_HOSTNAME: assistantHostEnabled ? (liveHostnames.?assistant ?? '') : ''
      PLATFORM_LOGIN_CLIENT_ID: platformLoginOn ? platformLoginClientId : ''
      PLATFORM_LOGIN_HOSTNAME: liveLoginHostname
      PLATFORM_APP_ORIGINS: platformLoginOn ? join(appOrigins, ',') : ''
      GENAI_PUBLIC_API_URL: platformLoginOn && !empty(liveHostnames.?api ?? '') ? 'https://${liveHostnames.api}' : ''
      GENAI_HOSTNAME_BINDER_PRINCIPAL_ID: binderOn ? binderIdentity!.properties.principalId : ''
      GENAI_HOSTNAME_BINDER_AUDIENCE: binderOn ? hostnameBinderAudience : ''
      GENAI_HOSTNAME_BINDER_TENANT_ID: binderOn ? tenant().tenantId : ''
      GENAI_HOSTNAME_BINDER_SIGNING_ALGORITHMS: binderOn ? hostnameBinderSigningAlgorithms : ''
      GENAI_HOSTNAME_BINDER_RETIRE_CLASSICAL_SIGNATURES: binderOn ? hostnameBinderRetireClassicalSignatures : ''
      GENAI_DNS_ZONE: binderOn && createDnsZone ? dnsZoneName : ''
      GENAI_ASSISTANT_HOST_FQDN: binderOn ? existingHost.properties.configuration.ingress.fqdn : ''
      GENAI_ASSISTANT_HOST_VERIFICATION_ID: binderOn
        ? existingHostedEnv.properties.customDomainConfiguration.customDomainVerificationId
        : ''
      GENAI_ASSISTANT_HOST_STATIC_IP: binderOn ? existingHostedEnv.properties.staticIp : ''
      GENAI_HOSTNAME_LIMIT: binderOn && hostnameLimit > 0 ? string(hostnameLimit) : ''
      GENAI_DEMO_RECORDER_PRINCIPAL_ID: recorderJobOn ? recorderIdentity!.properties.principalId : ''
      GENAI_DEMO_RECORDER_AUDIENCE: recorderJobOn ? demoRecorderAudience : ''
      GENAI_DEMO_RECORDER_TENANT_ID: recorderJobOn ? tenant().tenantId : ''
      GENAI_DEMO_RECORDER_SIGNING_ALGORITHMS: recorderJobOn ? demoRecorderSigningAlgorithms : ''
      GENAI_DEMO_RECORDER_RETIRE_CLASSICAL_SIGNATURES: recorderJobOn ? demoRecorderRetireClassicalSignatures : ''
      GENAI_DEMO_RECORDER_JOB: recorderJobOn ? recorderJobId : ''
    }
    webSettings: {
      apiAudience: apiAudience
      altinnResource: altinnResource
    }
    storageAccountName: storageName
    storageShareName: infra ? storage!.outputs.shareName : 'data'
    hostnames: hostnames
    previousHostnames: previousHostnames
    customDomainsStage: customDomainsStage
    blockOriginHostname: blockOriginName
    blockOriginStage: blockOriginStage
    existingCertificates: existingCertificates
    postgresHost: infra && deployDatabases ? postgres!.outputs.fqdn : existingPostgres.properties.fullyQualifiedDomainName
    postgresDatabase: platformDatabase
    knowledge: knowledgeServerStage == 'apps'
      ? {
          host: knowledgeHost
          database: knowledgeDatabaseName
          vcores: knowledgePostgresVCores
          conversionsUrl: infra
            ? storage!.outputs.conversionsUrl
            : '${existingStorage.properties.primaryEndpoints.blob}conversions'
          api: {
            id: knowledgeApiIdentity!.id
            clientId: knowledgeApiIdentity!.properties.clientId
            name: knowledgeApiIdentity!.name
          }
          worker: {
            id: knowledgeWorkerIdentity!.id
            clientId: knowledgeWorkerIdentity!.properties.clientId
            name: knowledgeWorkerIdentity!.name
          }
        }
      : {}
    knowledgeSetup: knowledgeSetup
    platformBackup: backupsEnabled
      ? {
          pgDumpImage: pgDumpImage
          schedule: platformBackupSchedule
          writer: { id: backupIdentity!.id, clientId: backupIdentity!.properties.clientId }
          containerUrl: 'https://${platformBackupStorageName}.blob.${environment().suffixes.storage}/${platformBackupContainer}'
          drillHost: '${baseName}-pg-restore-drill.postgres.database.azure.com'
        }
      : {}
    minReplicas: minReplicas
    maxReplicas: maxReplicas
    apiDatabasePoolMax: apiDatabasePoolMax
    workerDatabasePoolMax: workerDatabasePoolMax
    workerRevisionsMode: workerRevisionsMode
    cpu: cpu
    memory: memory
    workerCpu: workerCpu
    workerMemory: workerMemory
  }
}

module assistantHostInfra 'modules/assistant-host-infra.bicep' = if (assistantHostEnabled && infra) {
  name: 'assistant-host-infra'
  params: {
    name: baseName
    location: location
    tags: allTags
    workspaceId: infra
      ? monitoring!.outputs.workspaceId
      : resourceId('Microsoft.OperationalInsights/workspaces', '${baseName}-logs')
    registryName: registryName
    keyVaultPublicNetworkAccess: keyVaultPublicNetworkAccess
  }
}

module assistantHost 'modules/assistant-host.bicep' = if (assistantHostEnabled && !candidate) {
  name: 'assistant-host'
  dependsOn: [assistantHostInfra]
  params: {
    name: baseName
    location: location
    tags: allTags
    registryName: registryName
    appsImage: appsImage
    apiUpstream: 'https://${apps.outputs.fqdn}'
    ansattportenIssuer: ansattportenIssuer
    bffProxyKey: assistantBffEnabled
    hostedHostnames: concat(servedNames, loginNames, previousHosted)
    redirectHosts: hostRedirects
    blockOrigin: blockOrigin
    keptDomains: keptOn ? existingHost.properties.configuration.ingress.?customDomains ?? [] : []
  }
}

module hostnameBinder 'modules/hostname-binder.bicep' = if (binderJobOn && !candidate) {
  name: 'hostname-binder'
  dependsOn: [assistantHost]
  params: {
    name: baseName
    location: location
    tags: allTags
    registryName: registryName
    workerImage: workerImage
    identityId: binderOn ? binderIdentity!.id : ''
    identityClientId: binderOn ? binderIdentity!.properties.clientId : ''
    identityPrincipalId: binderOn ? binderIdentity!.properties.principalId : ''
    apiUrl: 'https://${apps.outputs.fqdn}'
    audience: hostnameBinderAudience
    dnsZoneName: createDnsZone ? dnsZoneName : ''
    reservedHostnames: map(concat(servedNames, loginNames, previousHosted), h => h.hostname)
  }
}

// Written with the infrastructure, not with the binder's job, which the candidate leaves out (issue 947).
module hostnameBinderAlerts 'modules/hostname-binder-alerts.bicep' = if (binderJobOn && alertsEnabled && infra) {
  name: 'hostname-binder-alerts'
  params: {
    name: baseName
    tags: allTags
    identityClientId: binderOn ? binderIdentity!.properties.clientId : ''
    identityPrincipalId: binderOn ? binderIdentity!.properties.principalId : ''
    actionGroupId: alertsEnabled && infra ? alerts!.outputs.actionGroupId : ''
    mailWrites: 2 <= alertMailMaxSeverity
  }
}

var boundApps = filter(
  ['api', 'portal', 'console'],
  app => !empty(liveHostnames[?app] ?? '') && (customDomainsStage == 'certificates' || contains(previousHostnames, app))
)
var recorderUrls = toObject(
  ['api', 'portal', 'console'],
  app => app,
  app => 'https://${contains(boundApps, app) ? liveHostnames[app] : apps.outputs.defaultFqdns[app]}'
)

module demoRecorder 'modules/demo-recorder.bicep' = if (recorderJobOn && !candidate) {
  name: 'demo-recorder'
  params: {
    name: baseName
    location: location
    tags: allTags
    registryName: registryName
    vaultName: vaultName
    recorderImage: recorderImage
    identityId: recorderOn ? recorderIdentity!.id : ''
    identityClientId: recorderOn ? recorderIdentity!.properties.clientId : ''
    identityPrincipalId: recorderOn ? recorderIdentity!.properties.principalId : ''
    apiUrl: recorderUrls.api
    portalUrl: recorderUrls.portal
    consoleUrl: recorderUrls.console
    audience: demoRecorderAudience
    settings: demoRecorderSettings
  }
}

module blockPreview 'modules/block-preview.bicep' = if (blockPreviewOn && !candidate) {
  name: 'block-preview'
  dependsOn: [apps]
  params: {
    name: baseName
    location: location
    tags: allTags
    registryName: registryName
    vaultName: vaultName
    image: blockPreviewImage
    tokenSecretName: blockPreviewTokenSecretName
  }
}

module alerts 'modules/alerts.bicep' = if (alertsEnabled && infra) {
  name: 'alerts'
  params: {
    name: baseName
    environmentName: environmentName
    location: location
    tags: allTags
    workspaceId: infra ? monitoring!.outputs.workspaceId : ''
    insightsName: infra ? monitoring!.outputs.insightsName : ''
    apiAppName: apps.outputs.appName
    workerAppName: apps.outputs.workerName
    doclingAppName: apps.outputs.doclingName
    doclingMemoryGiB: apps.outputs.doclingMemoryGiB
    healthUrl: 'https://${!empty(liveHostnames.?api ?? '') && (customDomainsStage == 'certificates' || contains(previousHostnames, 'api')) ? liveHostnames.api : apps.outputs.fqdn}/health'
    emails: alertEmails
    healthCheckFrequencySeconds: healthCheckFrequencySeconds
    thresholds: alertThresholds
    postgresServerId: existingPostgres.id
    postgresUserConnections: postgresConnections.maxConnections[postgresSkuName] - postgresConnections.reservedConnections
    backupJobName: apps.outputs.platformBackupJobName
    serviceHealthAlert: serviceHealthAlertEnabled
    mailMaxSeverity: alertMailMaxSeverity
    keyVaultName: vaultName
  }
}

var budgetNotifications = [
  { threshold: 80, type: 'Actual' }
  { threshold: 100, type: 'Actual' }
  { threshold: 100, type: 'Forecasted' }
]
var infraBudgetNotifications = filter(budgetNotifications, n => n.type == 'Actual')
module infraBudget 'modules/budget.bicep' = if (alertsEnabled && infra && infraBudgetAmount > 0) {
  name: 'budget-infra'
  params: {
    name: 'budget-genki-infra'
    amount: infraBudgetAmount
    startDate: budgetStartDate
    actionGroupId: alertsEnabled && infra ? alerts!.outputs.actionGroupId : ''
    notifications: infraBudgetNotifications
  }
}

module modelsBudget 'modules/budget.bicep' = if (alertsEnabled && infra && modelsBudgetAmount > 0 && !empty(modelsBudgetResourceGroup)) {
  name: 'budget-models'
  scope: resourceGroup(empty(modelsBudgetResourceGroup) ? resourceGroup().name : modelsBudgetResourceGroup)
  params: {
    name: 'budget-genki-models'
    amount: modelsBudgetAmount
    startDate: budgetStartDate
    actionGroupId: alertsEnabled && infra ? alerts!.outputs.actionGroupId : ''
    notifications: budgetNotifications
  }
}

var lockNotes = 'genki: remove only on purpose (docs/runbook.md, "Backups").'
var lockOn = resourceLocksEnabled && infra

resource postgresLock 'Microsoft.Authorization/locks@2020-05-01' = if (lockOn) {
  scope: existingPostgres
  name: 'do-not-delete'
  properties: { level: 'CanNotDelete', notes: lockNotes }
  dependsOn: [postgres]
}

resource storageLock 'Microsoft.Authorization/locks@2020-05-01' = if (lockOn) {
  scope: existingStorage
  name: 'do-not-delete'
  properties: { level: 'CanNotDelete', notes: lockNotes }
  dependsOn: [storage]
}

resource vaultLock 'Microsoft.Authorization/locks@2020-05-01' = if (lockOn) {
  scope: existingVault
  name: 'do-not-delete'
  properties: { level: 'CanNotDelete', notes: lockNotes }
  dependsOn: [vault]
}

resource existingPlatformBackupStorage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: platformBackupStorageName
}

resource platformBackupLock 'Microsoft.Authorization/locks@2020-05-01' = if (lockOn && backupsEnabled) {
  scope: existingPlatformBackupStorage
  name: 'do-not-delete'
  properties: { level: 'CanNotDelete', notes: lockNotes }
  dependsOn: [platformBackup]
}

var zoneApps = filter(['api', 'portal', 'console'], app => !empty(hostnames[app]) && endsWith(hostnames[app], zoneSuffix))
var assistantInZone = assistantHostEnabled && endsWith(hostnames.?assistant ?? '', zoneSuffix)
// The candidate leaves the assistant host out, so its DNS records read the host as it runs.
var hostFqdn = candidate ? existingHost.properties.configuration.ingress.fqdn : assistantHost!.outputs.fqdn
var hostVerificationId = candidate
  ? existingHostedEnv.properties.customDomainConfiguration.customDomainVerificationId
  : assistantHost!.outputs.verificationId
var assistantRecords = assistantInZone
  ? [
      {
        label: replace(hostnames.assistant, zoneSuffix, '')
        target: hostFqdn
        verificationId: hostVerificationId
      }
    ]
  : []

module dns 'modules/dns.bicep' = if (createDnsZone && !empty(dnsZoneName) && infra) {
  name: 'dns'
  params: {
    zoneName: dnsZoneName
    tags: allTags
    verificationId: apps.outputs.verificationId
    records: [for app in zoneApps: {
      label: replace(hostnames[app], zoneSuffix, '')
      target: apps.outputs.defaultFqdns[app]
    }]
    otherRecords: assistantRecords
    hostedLabels: assistantHostEnabled
      ? concat(map(assignedNames, h => '${toLower(h.subdomain)}.apps'), platformLoginOn ? ['login.apps'] : [])
      : []
    hostedTarget: assistantHostEnabled ? hostFqdn : ''
    hostedVerificationId: assistantHostEnabled ? hostVerificationId : ''
    appsZone: binderOn
  }
}

module blockOriginDns 'modules/dns.bicep' = if (!empty(blockZone) && !empty(blockOriginName) && infra) {
  name: 'block-origin-dns'
  params: {
    zoneName: blockZone
    tags: allTags
    verificationId: apps.outputs.verificationId
    records: [
      {
        label: substring(blockOriginName, 0, length(blockOriginName) - length('.${blockZone}'))
        target: apps.outputs.fqdn
      }
    ]
  }
}

output apiUrl string = 'https://${apps.outputs.fqdn}'
output apiCandidateUrl string = apps.outputs.apiCandidateUrl
output apiCandidateRevision string = apps.outputs.apiCandidateRevision
output appUrls object = apps.outputs.defaultFqdns
output customDomainVerificationId string = apps.outputs.verificationId
output dnsNameServers array = createDnsZone && !empty(dnsZoneName) && infra ? dns!.outputs.nameServers : []
output containerAppName string = apps.outputs.appName
output workerAppName string = apps.outputs.workerName
output doclingAppName string = apps.outputs.doclingName
output registryName string = registryName
output registryLoginServer string = infra ? registry!.outputs.loginServer : existingRegistry.properties.loginServer
output keyVaultName string = vaultName
@description('The one address every outbound call from the environment leaves from (infra/README.md, "One outbound address").')
output outboundIp string = infra ? network!.outputs.outboundIp : existingOutboundIp.properties.ipAddress
output postgresHost string = infra && deployDatabases ? postgres!.outputs.fqdn : existingPostgres.properties.fullyQualifiedDomainName
output appIdentityClientId string = appIdentity.properties.clientId
output appIdentityName string = appIdentity.name
output securitySweepWriterClientId string = sweepWriterIdentity.properties.clientId
output knowledgePostgresHost string = knowledgeOn ? knowledgeHost : ''
output knowledgeApiIdentity object = knowledgeOn
  ? { name: knowledgeApiIdentity!.name, principalId: knowledgeApiIdentity!.properties.principalId }
  : {}
output knowledgeWorkerIdentity object = knowledgeOn
  ? { name: knowledgeWorkerIdentity!.name, principalId: knowledgeWorkerIdentity!.properties.principalId }
  : {}
output knowledgeSetupJobName string = apps.outputs.knowledgeSetupJobName
output platformBackupJobName string = apps.outputs.platformBackupJobName
output assistantHost object = assistantHostEnabled && !candidate
  ? {
      appName: assistantHost!.outputs.appName
      fqdn: assistantHost!.outputs.fqdn
      staticIp: assistantHost!.outputs.staticIp
      verificationId: assistantHost!.outputs.verificationId
      vaultName: take('${baseName}-hostkv', 24)
      dnsRecords: assistantHost!.outputs.dnsRecords
    }
  : {}
output hostnameBinder object = binderOn
  ? {
      jobName: binderJobOn && !candidate ? hostnameBinder!.outputs.jobName : ''
      identityName: binderIdentity!.name
      principalId: binderIdentity!.properties.principalId
    }
  : {}
output demoRecorder object = recorderOn
  ? {
      jobName: recorderJobOn && !candidate ? demoRecorder!.outputs.jobName : ''
      jobId: recorderJobOn ? recorderJobId : ''
      identityName: recorderIdentity!.name
      principalId: recorderIdentity!.properties.principalId
    }
  : {}
output blockOrigin object = empty(blockOriginName)
  ? {}
  : {
      origin: blockOrigin
      hostname: blockOriginName
      stage: blockOriginStage
      nameServers: !empty(blockZone) && infra ? blockOriginDns!.outputs.nameServers : []
      dnsRecords: [
        { type: 'CNAME', name: blockOriginName, value: apps.outputs.fqdn }
        { type: 'TXT', name: 'asuid.${blockOriginName}', value: apps.outputs.verificationId }
      ]
    }
@description('Whether this deploy applied the infrastructure, and the fingerprint it applied: deploy.yml compares the last full deploy\'s fingerprint with its own.')
output infrastructureDeployed bool = infra
output infraFingerprint string = infraFingerprint
output databasesDeployed bool = infra && deployDatabases
output databaseFingerprint string = databaseFingerprint
