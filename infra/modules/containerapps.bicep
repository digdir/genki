param name string
param platformTier string
param location string
param tags object
param appsSubnetId string
param workspaceId string
param insightsName string
param identityId string
param identityClientId string
param identityName string
param registryServer string
param keyVaultUri string
param keyVaultSecretNames array
@description('Gives the API the assistant host\'s proxy key, genai-proxy-key in Key Vault, which the BFF trusts the forwarded hostname by (ADR 0061).')
param bffProxyKey bool = false

@description('The Key Vault secret with the block preview renderer token (ADR 0073), given to the API only; empty while the renderer is off.')
param blockPreviewTokenSecretName string = ''

@description('The block preview renderer address, given to the API only; empty while the renderer is off.')
param blockPreviewUrl string = ''
@description('Reads the Key Vault secret named by platformLoginSecretName for the API: the secret of genki\'s own login client (ADR 0061).')
param platformLoginSecret bool = false
@description('The Key Vault secret that holds the platform login client\'s secret.')
param platformLoginSecretName string = 'platform-login-client-secret'
@description('Gives the portal and console the proxy key, so their nginx sends /auth/ and /api/ through the BFF (ADR 0034, ADR 0061).')
param platformAppsBff bool = false
param apiImage string
param apiRevisionSuffix string = ''
param apiLiveRevision string = ''
param apiPreviousRevision string = ''
param workerImage string
param appsImage string

@description('The Docling server image by digest (docker/docling).')
param doclingImage string

@description('Most Docling replicas at once; each converts one PDF at a time. 24 × 4 vCPU (issue 922): one conversion uses about 2.6 cores however many it gets, so more replicas, not bigger ones, convert more pages an hour.')
param doclingMaxReplicas int = 24

@description('Memory of a Docling replica in GiB, with 4 vCPU (Consumption allows at most 8). The out-of-memory alert and the idle restart read it (issue 922).')
param doclingMemoryGiB int = 8
@description('The deploy\'s candidate step (issue 947): only the API, on its new image. Every app and job that runs another image is left out of the template, so it keeps the image and the settings it runs with until users\' deploy gives it both.')
param candidate bool = false
param appVersion string
param workerVersion string = ''
param appEnv object
param identityEnv object
param webSettings object
param postgresHost string
param postgresDatabase string

@description('The knowledge server for the API and worker: { host, database, vcores, api: { id, clientId, name }, worker: { id, clientId, name } }. Empty: none.')
param knowledge object = {}

@description('The principals job: { host, admin: { id, clientId }, args }, run in the worker image. Empty: none.')
param knowledgeSetup object = {}

@description('The nightly copy of the platform database: { pgDumpImage, writer: { id, clientId }, containerUrl, schedule, drillHost }. Empty: none.')
param platformBackup object = {}
param storageAccountName string
param storageShareName string

@description('Custom hostnames per app: api, portal, console. Empty strings are skipped.')
param hostnames object

@allowed(['none', 'hostnames', 'certificates'])
param customDomainsStage string

@description('The block origin\'s hostname (ADR 0069), bound on the API app beside its own names. Empty: none.')
param blockOriginHostname string = ''

@allowed(['none', 'hostnames', 'certificates'])
param blockOriginStage string = 'none'

@description('The name each app had before hostnames, by app: bound with its certificate at any stage. Once the new name has its own, the web apps answer 301 from the old one.')
param previousHostnames object = {}

@description('Managed certificates that already exist in the environment, by app. Bound as they are instead of created.')
param existingCertificates object = {}
param minReplicas int
param maxReplicas int
param apiDatabasePoolMax int
param workerDatabasePoolMax int
param workerRevisionsMode string
param cpu string
param memory string
param workerCpu string
param workerMemory string

// Three quarters of the worker's memory for Node's heap; the rest for buffers, native code and the runtime.
var workerHeapMb = int(replace(workerMemory, 'Gi', '')) * 768

resource insights 'Microsoft.Insights/components@2020-02-02' existing = {
  name: insightsName
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: storageAccountName
}

resource environment 'Microsoft.App/managedEnvironments@2025-02-02-preview' = {
  name: '${name}-env'
  location: location
  tags: tags
  properties: {
    vnetConfiguration: {
      infrastructureSubnetId: appsSubnetId
      internal: false
    }
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    appLogsConfiguration: { destination: 'azure-monitor' }
    appInsightsConfiguration: { connectionString: insights.properties.ConnectionString }
    openTelemetryConfiguration: {
      tracesConfiguration: { destinations: ['appInsights'] }
      logsConfiguration: { destinations: ['appInsights'] }
    }
  }
}

resource environmentLogs 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  scope: environment
  name: 'logs'
  properties: {
    workspaceId: workspaceId
    logs: [{ categoryGroup: 'allLogs', enabled: true }]
  }
}

resource dataStorage 'Microsoft.App/managedEnvironments/storages@2025-02-02-preview' = {
  parent: environment
  name: 'data'
  properties: {
    azureFile: {
      accountName: storage.name
      accountKey: storage.listKeys().keys[0].value
      shareName: storageShareName
      accessMode: 'ReadWrite'
    }
  }
}

var appNames = ['api', 'portal', 'console']
var withHost = filter(appNames, app => !empty(hostnames[app]))

var certificateNames = toObject(appNames, app => app, app => existingCertificates[?app] ?? replace(hostnames[app], '.', '-'))

resource certificates 'Microsoft.App/managedEnvironments/managedCertificates@2025-02-02-preview' = [for app in withHost: if (customDomainsStage == 'certificates' && empty(existingCertificates[?app] ?? '')) {
  parent: environment
  name: certificateNames[app]
  location: location
  tags: tags
  properties: {
    subjectName: hostnames[app]
    domainControlValidation: 'CNAME'
  }
}]

var blockOn = !empty(blockOriginHostname) && blockOriginStage != 'none'
var blockCertified = blockOn && blockOriginStage == 'certificates'
var blockCertificateName = replace(blockOriginHostname, '.', '-')

resource blockCertificate 'Microsoft.App/managedEnvironments/managedCertificates@2025-02-02-preview' = if (blockCertified) {
  parent: environment
  name: blockCertificateName
  location: location
  tags: tags
  properties: {
    subjectName: blockOriginHostname
    domainControlValidation: 'CNAME'
  }
}

var blockDomains = blockOn
  ? [
      {
        name: blockOriginHostname
        bindingType: blockCertified ? 'SniEnabled' : 'Disabled'
        certificateId: blockCertified
          ? resourceId('Microsoft.App/managedEnvironments/managedCertificates', environment.name, blockCertificateName)
          : null
      }
    ]
  : []

var withPrevious = filter(appNames, app => !empty(previousHostnames[?app] ?? ''))

resource previousCertificates 'Microsoft.App/managedEnvironments/managedCertificates@2025-02-02-preview' = [for app in withPrevious: {
  parent: environment
  name: replace(previousHostnames[app], '.', '-')
  location: location
  tags: tags
  properties: {
    subjectName: previousHostnames[app]
    domainControlValidation: 'CNAME'
  }
}]

var customDomains = toObject(appNames, app => app, app => concat(
  empty(hostnames[app]) || customDomainsStage == 'none'
    ? []
    : [
        {
          name: hostnames[app]
          bindingType: customDomainsStage == 'certificates' ? 'SniEnabled' : 'Disabled'
          certificateId: customDomainsStage == 'certificates'
            ? resourceId('Microsoft.App/managedEnvironments/managedCertificates', environment.name, certificateNames[app])
            : null
        }
      ],
  empty(previousHostnames[?app] ?? '')
    ? []
    : [
        {
          name: previousHostnames[app]
          bindingType: 'SniEnabled'
          certificateId: resourceId('Microsoft.App/managedEnvironments/managedCertificates', environment.name, replace(previousHostnames[app], '.', '-'))
        }
      ]
))

var liveHostnames = toObject(appNames, app => app, app => !empty(previousHostnames[?app] ?? '') && customDomainsStage != 'certificates'
  ? previousHostnames[app]
  : hostnames[app])
var redirects = toObject(appNames, app => app, app => !empty(previousHostnames[?app] ?? '') && customDomainsStage == 'certificates'
  ? '${previousHostnames[app]}=${hostnames[app]}'
  : '')

var blockOrigin = blockCertified ? 'https://${blockOriginHostname}' : ''
var portalOrigin = empty(liveHostnames.portal) ? 'https://${name}-portal.${environment.properties.defaultDomain}' : 'https://${liveHostnames.portal}'
var blockEnv = blockCertified
  ? [
      { name: 'GENAI_BLOCK_ORIGIN', value: blockOrigin }
      { name: 'GENAI_BLOCK_FRAME_ANCESTORS', value: portalOrigin }
    ]
  : []

var secretEnv = [for secret in keyVaultSecretNames: {
  name: toUpper(replace(replace(secret, '-', '_'), '.', '_'))
  secretRef: secret
}]

var secrets = [for secret in keyVaultSecretNames: {
  name: secret
  keyVaultUrl: '${keyVaultUri}secrets/${secret}'
  identity: identityId
}]

var plainEnv = filter(map(items(appEnv), item => { name: item.key, value: string(item.value) }), pair => !empty(pair.value))
var identityPlainEnv = filter(map(items(identityEnv), item => { name: item.key, value: string(item.value) }), pair => !empty(pair.value))

var serverEnv = concat(
  [
    { name: 'GENAI_ENV', value: platformTier }
    { name: 'AZURE_CLIENT_ID', value: identityClientId }
    { name: 'PGHOST', value: postgresHost }
    { name: 'PGDATABASE', value: postgresDatabase }
    { name: 'PGUSER', value: identityName }
    { name: 'PGSSLMODE', value: 'require' }
    { name: 'DATA_DIR', value: '/data' }
    { name: 'BLOB_DIR', value: '/data/blobs' }
    { name: 'INGEST_FOLDER_ROOT', value: '/app/genki-docs' }
  ],
  identityPlainEnv,
  secretEnv,
  plainEnv
)

var dataVolume = [{ name: 'data', storageType: 'AzureFile', storageName: dataStorage.name }]
var dataMount = [{ volumeName: 'data', mountPath: '/data' }]

// Each app logs in to the knowledge server as its own identity; the shared identity has no role there.
var knowledgeEnv = empty(knowledge)
  ? { api: [], worker: [] }
  : toObject(['api', 'worker'], app => app, app => concat(
      [
        { name: 'KNOWLEDGE_PGHOST', value: knowledge.host }
        { name: 'KNOWLEDGE_PGDATABASE', value: knowledge.database }
        { name: 'KNOWLEDGE_READ_PGHOST', value: knowledge.host }
        { name: 'KNOWLEDGE_PGUSER', value: knowledge[app].name }
        { name: 'KNOWLEDGE_AZURE_CLIENT_ID', value: knowledge[app].clientId }
      ],
      app == 'worker'
        ? [
            { name: 'KNOWLEDGE_VCORES', value: string(knowledge.vcores) }
            { name: 'CONVERSIONS_BLOB_URL', value: knowledge.conversionsUrl }
          ]
        : []
    ))
var knowledgeIdentity = toObject(['api', 'worker'], app => app, app => empty(knowledge) ? {} : { '${knowledge[app].id}': {} })

// The Docling server's key (ADR 0042): only the worker and the server get it, so the API and the web apps, which
// share the environment and could reach internal ingress, are refused. It is not in keyVaultSecretNames, which
// every server app gets.
var doclingKeySecret = {
  name: 'docling-api-key'
  keyVaultUrl: '${keyVaultUri}secrets/docling-api-key'
  identity: identityId
}

var proxyKeySecret = bffProxyKey
  ? [{ name: 'genai-proxy-key', keyVaultUrl: '${keyVaultUri}secrets/genai-proxy-key', identity: identityId }]
  : []
var proxyKeyEnv = bffProxyKey ? [{ name: 'GENAI_PROXY_KEY', secretRef: 'genai-proxy-key' }] : []
var blockPreviewSecret = empty(blockPreviewTokenSecretName)
  ? []
  : [{ name: 'genai-block-preview-token', keyVaultUrl: '${keyVaultUri}secrets/${blockPreviewTokenSecretName}', identity: identityId }]
var blockPreviewEnv = empty(blockPreviewTokenSecretName) || empty(blockPreviewUrl)
  ? []
  : [
      { name: 'GENAI_BLOCK_PREVIEW_TOKEN', secretRef: 'genai-block-preview-token' }
      { name: 'GENAI_BLOCK_PREVIEW_URL', value: blockPreviewUrl }
    ]
var platformLoginSecretRef = platformLoginSecret
  ? [{ name: 'platform-login-client-secret', keyVaultUrl: '${keyVaultUri}secrets/${platformLoginSecretName}', identity: identityId }]
  : []
var platformLoginSecretEnv = platformLoginSecret
  ? [{ name: 'PLATFORM_LOGIN_CLIENT_SECRET', secretRef: 'platform-login-client-secret' }]
  : []

var apiAppName = '${name}-api'
var apiCandidateRevision = empty(apiRevisionSuffix) ? '' : '${apiAppName}--${apiRevisionSuffix}'
var apiCandidateLabelled = !empty(apiCandidateRevision) && !contains([apiLiveRevision, apiPreviousRevision], apiCandidateRevision)
var apiTraffic = empty(apiLiveRevision)
  ? [{ latestRevision: true, weight: 100 }]
  : concat(
      [{ revisionName: apiLiveRevision, weight: 100, label: 'live' }],
      apiCandidateLabelled ? [{ revisionName: apiCandidateRevision, weight: 0, label: 'candidate' }] : [],
      empty(apiPreviousRevision) || apiPreviousRevision == apiLiveRevision
        ? []
        : [{ revisionName: apiPreviousRevision, weight: 0, label: 'previous' }]
    )

resource api 'Microsoft.App/containerApps@2025-02-02-preview' = {
  name: '${name}-api'
  location: location
  tags: tags
  dependsOn: [certificates, previousCertificates, blockCertificate]
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: union({ '${identityId}': {} }, knowledgeIdentity.api)
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: empty(apiLiveRevision) ? 'Single' : 'Multiple'
      ingress: {
        external: true
        targetPort: 8080
        transport: 'auto'
        allowInsecure: false
        customDomains: concat(customDomains.api, blockDomains)
        traffic: apiTraffic
      }
      registries: [{ server: registryServer, identity: identityId }]
      secrets: concat(secrets, proxyKeySecret, platformLoginSecretRef, blockPreviewSecret)
    }
    template: {
      revisionSuffix: empty(apiRevisionSuffix) ? null : apiRevisionSuffix
      containers: [
        {
          name: 'api'
          image: apiImage
          resources: { cpu: json(cpu), memory: memory }
          env: concat([{ name: 'PORT', value: '8080' }, { name: 'APP_VERSION', value: appVersion }, { name: 'DATABASE_POOL_MAX', value: string(apiDatabasePoolMax) }], serverEnv, knowledgeEnv.api, proxyKeyEnv, platformLoginSecretEnv, blockEnv, blockPreviewEnv)
          volumeMounts: dataMount
          probes: [
            { type: 'Liveness', httpGet: { path: '/health', port: 8080 }, periodSeconds: 30 }
            { type: 'Readiness', httpGet: { path: '/health', port: 8080 }, periodSeconds: 10 }
          ]
        }
      ]
      volumes: dataVolume
      scale: { minReplicas: minReplicas, maxReplicas: maxReplicas }
      terminationGracePeriodSeconds: 330
    }
  }
}

resource worker 'Microsoft.App/containerApps@2025-02-02-preview' = if (!candidate) {
  name: '${name}-worker'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: union({ '${identityId}': {} }, knowledgeIdentity.worker)
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: workerRevisionsMode
      registries: [{ server: registryServer, identity: identityId }]
      secrets: concat(secrets, [doclingKeySecret])
    }
    template: {
      containers: [
        union(
          {
            name: 'worker'
            image: workerImage
            resources: { cpu: json(workerCpu), memory: workerMemory }
            env: concat([{ name: 'APP_VERSION', value: empty(workerVersion) ? appVersion : workerVersion }, { name: 'DATABASE_POOL_MAX', value: string(workerDatabasePoolMax) }], serverEnv, knowledgeEnv.worker, doclingEnv, [
              { name: 'NODE_OPTIONS', value: '--max-old-space-size=${workerHeapMb}' }
            ])
            volumeMounts: dataMount
          },
          // 503 until the worker has reached the knowledge server and found it bound to this platform server.
          empty(knowledge)
            ? {}
            : { probes: [{ type: 'Readiness', httpGet: { path: '/readyz', port: 8081 }, periodSeconds: 10 }] }
        )
      ]
      volumes: dataVolume
      scale: { minReplicas: 1, maxReplicas: 1 }
    }
  }
}

// The Docling server (ADR 0042, issue 476): PDF conversions for knowledge.convert. Internal TCP ingress, since
// HTTP ingress ends a request after 240 s and a conversion takes minutes; the worker submits a file on the async
// route and polls its task every 30 s on one connection, since TCP ingress closes a connection idle for 300 s
// (issue 906). One conversion per replica (one Docling worker on 4 vCPU), and replicas start on open
// connections, from zero: a connection to the app's name is held until the first replica is up (74 s in test,
// issue 867; 60-64 s in 9 of 10 starts from zero, issue 1316). One replica waits on weekdays 07-17 Oslo time. It keeps nothing past a replica: no volume, results dropped once fetched, OCR page images
// in /tmp deleted after each region, and WARNING logs, which still name the file and page when Tesseract fails on
// one. The platform identity is there only to pull the image and read the key: code in the container, which
// parses untrusted PDFs, cannot get a token for it.
resource docling 'Microsoft.App/containerApps@2025-02-02-preview' = if (!candidate) {
  name: '${name}-docling'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identityId}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: false
        transport: 'tcp'
        targetPort: 5001
        exposedPort: 5001
      }
      registries: [{ server: registryServer, identity: identityId }]
      secrets: [doclingKeySecret]
      identitySettings: [{ identity: identityId, lifecycle: 'None' }]
    }
    template: {
      containers: [
        {
          name: 'docling'
          image: doclingImage
          resources: { cpu: json('4'), memory: '${doclingMemoryGiB}Gi' }
          env: [
            { name: 'DOCLING_SERVE_API_KEY', secretRef: doclingKeySecret.name }
            // A replica keeps memory after a conversion; idle above half its memory, it restarts (genki_busy.py, issue 922)
            { name: 'GENKI_DOCLING_RESTART_IDLE_GIB', value: '${doclingMemoryGiB / 2}${doclingMemoryGiB % 2 == 1 ? '.5' : ''}' }
            { name: 'DOCLING_SERVE_ENG_LOC_NUM_WORKERS', value: '1' }
            { name: 'DOCLING_NUM_THREADS', value: '4' }
            { name: 'OMP_NUM_THREADS', value: '4' }
            // At most 4 pages wait between the steps of a conversion, not 100: a 248-page file peaked at 4.75 GiB instead of 11.0 (issue 922)
            { name: 'DOCLING_SERVE_QUEUE_MAX_SIZE', value: '4' }
            { name: 'DOCLING_SERVE_MAX_SYNC_WAIT', value: '21600' }
            { name: 'DOCLING_SERVE_SINGLE_USE_RESULTS', value: 'true' }
            { name: 'DOCLING_SERVE_RESULT_REMOVAL_DELAY', value: '1' }
            { name: 'DOCLING_SERVE_SCRATCH_PATH', value: '/tmp/docling' }
            { name: 'DOCLING_SERVE_LOG_LEVEL', value: 'WARNING' }
            { name: 'DOCLING_SERVE_ENABLE_UI', value: 'false' }
            { name: 'DOCLING_SERVE_ENABLE_API_DOCS', value: 'false' }
            { name: 'DOCLING_SERVE_SHOW_VERSION_INFO', value: 'false' }
            { name: 'DOCLING_SERVE_ENABLE_CAPABILITIES_ENDPOINT', value: 'false' }
            { name: 'DOCLING_SERVE_OTEL_ENABLE_METRICS', value: 'false' }
            { name: 'DOCLING_SERVE_OTEL_ENABLE_PROMETHEUS', value: 'false' }
          ]
          probes: [
            // 503 until the models are loaded. Every 2 s, so a ready replica takes a file within 2 s, not up
            // to 10; the start-up budget stays 300 s, and readiness still allows 30 s of failed checks (#1316)
            { type: 'Startup', httpGet: { path: '/ready', port: 5001 }, periodSeconds: 2, failureThreshold: 150 }
            { type: 'Readiness', httpGet: { path: '/ready', port: 5001 }, periodSeconds: 2, failureThreshold: 15 }
            { type: 'Liveness', httpGet: { path: '/livez', port: 5001 }, periodSeconds: 30 }
          ]
        }
      ]
      // A stopped replica (scale-in, a new revision) gets 10 minutes, but docling-serve waits only for a request in
      // flight, not for a task between polls: the worker submits a lost task again (issue 906)
      terminationGracePeriodSeconds: 600
      scale: {
        minReplicas: 0
        maxReplicas: doclingMaxReplicas
        rules: [
          { name: 'connections', tcp: { metadata: { concurrentConnections: '1' } } }
          // One replica waits on weekdays 07-17 Oslo time, so a file sent with a question in working hours
          // is read within seconds, not after a 60-70 s start from zero (#1316). Nights and weekends start
          // from zero; a public holiday on a weekday is warm like any weekday.
          {
            name: 'working-hours'
            custom: {
              type: 'cron'
              metadata: {
                timezone: 'Europe/Oslo'
                start: '0 7 * * 1-5'
                end: '0 17 * * 1-5'
                desiredReplicas: '1'
              }
            }
          }
        ]
      }
    }
  }
}

// By the app's name: the internal FQDN goes to the environment's HTTP ingress, which has nothing on 5001, so no
// connection ever reached Docling by it, awake or not (issue 867).
var doclingUrl = 'http://${name}-docling:5001'
// Replicas kept for files sent with a question, so a question never waits behind ingestion (ADR 0077).
// Set without measuring the wait for a replica.
var uploadDoclingReplicas = 2
var doclingEnv = [
  { name: 'DOCLING_URL', value: doclingUrl }
  { name: 'DOCLING_API_KEY', secretRef: doclingKeySecret.name }
  // One conversion a replica, so the worker converts as many files at once as the server has replicas:
  // ingestion all but the upload replicas, uploads the rest.
  { name: 'KNOWLEDGE_CONVERT_CONCURRENCY', value: string(doclingMaxReplicas - uploadDoclingReplicas) }
  { name: 'UPLOAD_CONVERT_CONCURRENCY', value: string(uploadDoclingReplicas) }
]

// The principals job (ADR 0042): run by hand, inside the environment's network, the only place the
// knowledge server can be reached from. The platform side logs in as the app identity, the only one
// that can read the platform server's id; the knowledge side as the knowledge admin identity.
var platformTenantEnv = filter(identityPlainEnv, pair => pair.name == 'PLATFORM_TENANT')

// Azure evaluates a resource it does not deploy, so each read of knowledgeSetup sits behind `setupOn ?`.
var setupOn = !empty(knowledgeSetup)

resource knowledgeSetupJob 'Microsoft.App/jobs@2025-02-02-preview' = if (setupOn && !candidate) {
  name: '${name}-knowledge-setup'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: union({ '${identityId}': {} }, setupOn ? { '${knowledgeSetup.admin.id}': {} } : {})
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
      replicaTimeout: 600
      replicaRetryLimit: 0
      registries: [{ server: registryServer, identity: identityId }]
    }
    template: {
      containers: [
        {
          name: 'setup'
          image: workerImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          command: ['node', 'scripts/knowledge-server-setup.ts']
          args: setupOn ? knowledgeSetup.args : []
          env: concat(
            [
              { name: 'AZURE_CLIENT_ID', value: identityClientId }
              { name: 'PGHOST', value: postgresHost }
              { name: 'PGDATABASE', value: postgresDatabase }
              { name: 'PGUSER', value: identityName }
              { name: 'PGSSLMODE', value: 'require' }
            ],
            platformTenantEnv,
            setupOn
              ? [
                  { name: 'KNOWLEDGE_PGHOST', value: knowledgeSetup.host }
                  { name: 'KNOWLEDGE_ADMIN_AZURE_CLIENT_ID', value: knowledgeSetup.admin.clientId }
                ]
              : []
          )
        }
      ]
    }
  }
}

// The nightly copy (docs/runbook.md, "Backups"): the app identity reads, the backup identity writes.
var backupOn = !empty(platformBackup)
var platformLoginEnv = [
  { name: 'PGHOST', value: postgresHost }
  { name: 'PGDATABASE', value: postgresDatabase }
  { name: 'PGUSER', value: identityName }
  { name: 'PGSSLMODE', value: 'require' }
]
var dumpFile = '/work/platform.dump'
var tokenFile = '/work/pgtoken'

resource platformBackupJob 'Microsoft.App/jobs@2025-02-02-preview' = if (backupOn && !candidate) {
  name: '${name}-pg-backup'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: union({ '${identityId}': {} }, backupOn ? { '${platformBackup.writer.id}': {} } : {})
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Schedule'
      scheduleTriggerConfig: {
        cronExpression: backupOn ? platformBackup.schedule : ''
        parallelism: 1
        replicaCompletionCount: 1
      }
      replicaTimeout: 3600
      replicaRetryLimit: 1
      registries: [{ server: registryServer, identity: identityId }]
    }
    template: {
      volumes: [{ name: 'work', storageType: 'EmptyDir' }]
      initContainers: [
        {
          name: 'token'
          image: workerImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          command: ['node', 'scripts/platform-backup.ts', 'token']
          env: [
            { name: 'AZURE_CLIENT_ID', value: identityClientId }
            { name: 'PGTOKEN_FILE', value: tokenFile }
          ]
          volumeMounts: [{ volumeName: 'work', mountPath: '/work' }]
        }
        {
          name: 'dump'
          image: backupOn ? platformBackup.pgDumpImage : ''
          resources: { cpu: json('0.5'), memory: '1Gi' }
          command: [
            'sh'
            '-c'
            'PGPASSWORD="$(cat ${tokenFile})" && rm ${tokenFile} && export PGPASSWORD && exec pg_dump --format=custom --compress=6 --enable-row-security --file=${dumpFile}'
          ]
          env: concat(platformLoginEnv, [{ name: 'PGOPTIONS', value: '-c app.platform_access=backup' }])
          volumeMounts: [{ volumeName: 'work', mountPath: '/work' }]
        }
      ]
      containers: [
        {
          name: 'upload'
          image: workerImage
          resources: { cpu: json('0.5'), memory: '1Gi' }
          command: ['node', 'scripts/platform-backup.ts', 'upload']
          env: [
            { name: 'AZURE_CLIENT_ID', value: backupOn ? platformBackup.writer.clientId : '' }
            { name: 'BACKUP_FILE', value: dumpFile }
            { name: 'BACKUP_CONTAINER_URL', value: backupOn ? platformBackup.containerUrl : '' }
          ]
          volumeMounts: [{ volumeName: 'work', mountPath: '/work' }]
        }
      ]
    }
  }
}

// The restore drill's row counts, run by .github/workflows/platform-restore-drill.yml against the throwaway server.
resource restoreCheckJob 'Microsoft.App/jobs@2025-02-02-preview' = if (backupOn && !candidate) {
  name: '${name}-pg-restore-check'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identityId}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
      replicaTimeout: 600
      replicaRetryLimit: 0
      registries: [{ server: registryServer, identity: identityId }]
    }
    template: {
      containers: [
        {
          name: 'check'
          image: workerImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          command: ['node', 'scripts/platform-backup.ts', 'count']
          env: concat(platformLoginEnv, [
            { name: 'AZURE_CLIENT_ID', value: identityClientId }
            { name: 'DRILL_PGHOST', value: backupOn ? platformBackup.drillHost : '' }
          ])
        }
      ]
    }
  }
}

var apiPublicUrl = empty(liveHostnames.api) ? 'https://${api.properties.configuration.ingress.fqdn}' : 'https://${liveHostnames.api}'

var webProxyKeySecret = platformAppsBff ? proxyKeySecret : []
var webProxyKeyEnv = platformAppsBff ? proxyKeyEnv : []

var webApps = [
  {
    app: 'portal'
    env: {
      GENAI_BLOCK_ORIGIN: blockOrigin
    }
  }
  {
    app: 'console'
    env: {
      ENVIRONMENT: platformTier
    }
  }
]

resource web 'Microsoft.App/containerApps@2025-02-02-preview' = [for item in webApps: if (!candidate) {
  name: '${name}-${item.app}'
  location: location
  tags: tags
  dependsOn: [certificates, previousCertificates]
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identityId}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 8080
        transport: 'auto'
        allowInsecure: false
        customDomains: customDomains[item.app]
      }
      registries: [{ server: registryServer, identity: identityId }]
      secrets: webProxyKeySecret
    }
    template: {
      containers: [
        {
          name: item.app
          image: appsImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: concat(
            filter(
              concat(
                [
                  { name: 'APP', value: item.app }
                  { name: 'API_UPSTREAM', value: 'https://${api.properties.configuration.ingress.fqdn}' }
                  { name: 'PUBLIC_API_BASE', value: apiPublicUrl }
                  { name: 'API_AUDIENCE', value: webSettings.apiAudience }
                  { name: 'ALTINN_RESOURCE', value: webSettings.altinnResource }
                  { name: 'GENAI_REDIRECT_HOSTS', value: redirects[item.app] }
                ],
                map(items(item.env), pair => { name: pair.key, value: string(pair.value) })
              ),
              pair => !empty(pair.value)
            ),
            webProxyKeyEnv
          )
          probes: [
            { type: 'Liveness', httpGet: { path: '/healthz', port: 8080 }, periodSeconds: 30 }
            { type: 'Readiness', httpGet: { path: '/healthz', port: 8080 }, periodSeconds: 10 }
          ]
        }
      ]
      scale: { minReplicas: minReplicas, maxReplicas: maxReplicas }
      terminationGracePeriodSeconds: 330
    }
  }
}]

output environmentName string = environment.name
output verificationId string = environment.properties.customDomainConfiguration.customDomainVerificationId
output appName string = api.name
// Names, not the resources: the candidate leaves those out, and Azure reads a reference even when it skips the resource.
output workerName string = '${name}-worker'
output webAppNames array = [for item in webApps: '${name}-${item.app}']
output doclingName string = '${name}-docling'
output doclingMemoryGiB int = doclingMemoryGiB
output knowledgeSetupJobName string = setupOn ? '${name}-knowledge-setup' : ''
output platformBackupJobName string = backupOn ? '${name}-pg-backup' : ''
output fqdn string = api.properties.configuration.ingress.fqdn
output apiCandidateRevision string = apiCandidateRevision
output apiCandidateUrl string = !empty(apiLiveRevision) && apiCandidateLabelled
  ? 'https://${apiAppName}---candidate.${environment.properties.defaultDomain}'
  : 'https://${api.properties.configuration.ingress.fqdn}'
output defaultFqdns object = {
  api: api.properties.configuration.ingress.fqdn
  portal: '${name}-portal.${environment.properties.defaultDomain}'
  console: '${name}-console.${environment.properties.defaultDomain}'
}
