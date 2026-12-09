param name string
param location string
param tags object
param jobsEnabled bool

@allowed(['org', 'repo'])
param runnerScope string

@allowed(['app', 'pat'])
param credentialKind string
param githubAppId string
param githubAppInstallationId string
param credentialSecretName string
param imageTag string
param smallMaxExecutions int
param largeMaxExecutions int

param addressPrefix string = '10.90.0.0/23'
param runnersSubnetPrefix string = '10.90.0.0/24'

var acrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var acrPush = '8311e382-0749-4cb8-b61a-304f252e45ec'
var secretsUser = '4633458b-17de-408a-b874-0445c86b69e6'
var suffix = uniqueString(resourceGroup().id)

var sizes = [
  { size: 'small', cpu: '1.0', memory: '2Gi', maxExecutions: smallMaxExecutions }
  { size: 'large', cpu: '4.0', memory: '8Gi', maxExecutions: largeMaxExecutions }
]

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${name}-runner-id'
  location: location
  tags: tags
}

resource pushIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${name}-push-id'
  location: location
  tags: tags
}

resource pushFromMain 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: pushIdentity
  name: 'github-ci-runners-environment'
  properties: {
    issuer: 'https://token.actions.githubusercontent.com'
    subject: 'repo:digdir/genki:environment:ci-runners'
    audiences: ['api://AzureADTokenExchange']
  }
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: take('genkicirunners${suffix}', 50)
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: {
    adminUserEnabled: false
  }
}

resource pull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: registry
  name: guid(registry.id, identity.id, acrPull)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPull)
  }
}

resource push 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: registry
  name: guid(registry.id, pushIdentity.id, acrPush)
  properties: {
    principalId: pushIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPush)
  }
}

resource vault 'Microsoft.KeyVault/vaults@2024-11-01' = {
  name: take('genki-ci-${suffix}', 24)
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
    publicNetworkAccess: 'Enabled'
    networkAcls: { defaultAction: 'Allow', bypass: 'AzureServices' }
  }
}

resource credential 'Microsoft.KeyVault/vaults/secrets@2024-11-01' existing = if (jobsEnabled) {
  parent: vault
  name: credentialSecretName
}

resource readCredential 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (jobsEnabled) {
  scope: credential
  name: guid(vault.id, credentialSecretName, identity.id, secretsUser)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', secretsUser)
  }
}

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: '${name}-vnet'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: [addressPrefix] }
    subnets: [
      {
        name: 'runners'
        properties: {
          addressPrefix: runnersSubnetPrefix
          delegations: [{ name: 'runners', properties: { serviceName: 'Microsoft.App/environments' } }]
          serviceEndpoints: [{ service: 'Microsoft.Storage', locations: [location] }]
        }
      }
    ]
  }
}

var runnersSubnetId = resourceId('Microsoft.Network/virtualNetworks/subnets', network.name, 'runners')

resource cacheAccount 'Microsoft.Storage/storageAccounts@2024-01-01' = {
  name: take('genkicicache${suffix}', 24)
  location: location
  tags: tags
  kind: 'FileStorage'
  sku: { name: 'Premium_LRS' }
  properties: {
    allowSharedKeyAccess: false
    allowBlobPublicAccess: false
    supportsHttpsTrafficOnly: false
    minimumTlsVersion: 'TLS1_2'
    publicNetworkAccess: 'Enabled'
    networkAcls: {
      defaultAction: 'Deny'
      bypass: 'None'
      virtualNetworkRules: [{ id: runnersSubnetId, action: 'Allow' }]
    }
  }
}

resource cacheFiles 'Microsoft.Storage/storageAccounts/fileServices@2024-01-01' = {
  parent: cacheAccount
  name: 'default'
}

resource cacheShare 'Microsoft.Storage/storageAccounts/fileServices/shares@2024-01-01' = {
  parent: cacheFiles
  name: 'cache'
  properties: {
    enabledProtocols: 'NFS'
    rootSquash: 'NoRootSquash'
    shareQuota: 100
  }
}

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${name}-logs'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource environment 'Microsoft.App/managedEnvironments@2025-02-02-preview' = {
  name: '${name}-env'
  location: location
  tags: tags
  properties: {
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    vnetConfiguration: { infrastructureSubnetId: runnersSubnetId, internal: true }
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: workspace.properties.customerId
        sharedKey: workspace.listKeys().primarySharedKey
      }
    }
  }
}

resource cacheStorage 'Microsoft.App/managedEnvironments/storages@2025-02-02-preview' = {
  parent: environment
  name: 'cache'
  properties: {
    nfsAzureFile: {
      server: '${cacheAccount.name}.file.${az.environment().suffixes.storage}'
      shareName: '/${cacheAccount.name}/${cacheShare.name}'
      accessMode: 'ReadWrite'
    }
  }
}

var image = '${registry.properties.loginServer}/genki-ci-runner:${imageTag}'
var cacheVolume = { name: 'cache', storageType: 'NfsAzureFile', storageName: cacheStorage.name }

var appMetadata = credentialKind == 'app'
  ? { applicationID: githubAppId, installationID: githubAppInstallationId }
  : {}

var credentialEnv = credentialKind == 'app'
  ? [
      { name: 'GITHUB_APP_ID', value: githubAppId }
      { name: 'GITHUB_APP_INSTALLATION_ID', value: githubAppInstallationId }
      { name: 'GITHUB_APP_KEY', secretRef: 'github-credential' }
    ]
  : [{ name: 'GITHUB_PAT', secretRef: 'github-credential' }]

resource runnerJobs 'Microsoft.App/jobs@2025-02-02-preview' = [for s in sizes: if (jobsEnabled) {
  name: '${name}-runner-${s.size}'
  location: location
  tags: tags
  dependsOn: [pull, readCredential]
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Event'
      replicaTimeout: 2700
      replicaRetryLimit: 0
      eventTriggerConfig: {
        parallelism: 1
        replicaCompletionCount: 1
        scale: {
          minExecutions: 0
          maxExecutions: s.maxExecutions
          pollingInterval: 10
          rules: [
            {
              name: 'github-queue'
              type: 'github-runner'
              metadata: union(
                {
                  githubAPIURL: 'https://api.github.com'
                  owner: 'digdir'
                  runnerScope: runnerScope
                  repos: 'genki'
                  labels: 'genki-${s.size}'
                  targetWorkflowQueueLength: '1'
                  noDefaultLabels: 'true'
                },
                appMetadata
              )
              auth: [
                {
                  secretRef: 'github-credential'
                  triggerParameter: credentialKind == 'app' ? 'appKey' : 'personalAccessToken'
                }
              ]
            }
          ]
        }
      }
      registries: [{ server: registry.properties.loginServer, identity: identity.id }]
      secrets: [
        {
          name: 'github-credential'
          keyVaultUrl: '${vault.properties.vaultUri}secrets/${credentialSecretName}'
          identity: identity.id
        }
      ]
      identitySettings: [{ identity: identity.id, lifecycle: 'None' }]
    }
    template: {
      containers: [
        {
          name: 'runner'
          image: image
          resources: { cpu: json(s.cpu), memory: s.memory }
          env: concat(credentialEnv, [
            { name: 'RUNNER_SCOPE', value: runnerScope }
            { name: 'RUNNER_LABELS', value: 'genki-${s.size}' }
          ])
          volumeMounts: [{ volumeName: 'cache', mountPath: '/cache' }]
        }
      ]
      volumes: [cacheVolume]
    }
  }
}]

resource purge 'Microsoft.App/jobs@2025-02-02-preview' = if (jobsEnabled) {
  name: '${name}-cache-purge'
  location: location
  tags: tags
  dependsOn: [pull]
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Schedule'
      scheduleTriggerConfig: { cronExpression: '0 3 * * 0', parallelism: 1, replicaCompletionCount: 1 }
      replicaTimeout: 1800
      replicaRetryLimit: 1
      registries: [{ server: registry.properties.loginServer, identity: identity.id }]
      identitySettings: [{ identity: identity.id, lifecycle: 'None' }]
    }
    template: {
      containers: [
        {
          name: 'purge'
          image: image
          command: ['/usr/local/bin/genki-cache-purge']
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          volumeMounts: [{ volumeName: 'cache', mountPath: '/cache' }]
        }
      ]
      volumes: [cacheVolume]
    }
  }
}

output registryServer string = registry.properties.loginServer
output vaultName string = vault.name
output pushIdentityClientId string = pushIdentity.properties.clientId
