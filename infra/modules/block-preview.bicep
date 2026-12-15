param name string
param location string
param tags object
param registryName string
param vaultName string
param image string
param tokenSecretName string

var acrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var secretsUser = '4633458b-17de-408a-b874-0445c86b69e6'

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: registryName
}

resource vault 'Microsoft.KeyVault/vaults@2024-11-01' existing = {
  name: vaultName
}

resource token 'Microsoft.KeyVault/vaults/secrets@2024-11-01' existing = {
  parent: vault
  name: tokenSecretName
}

resource environment 'Microsoft.App/managedEnvironments@2025-02-02-preview' existing = {
  name: '${name}-env'
}

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${name}-block-preview'
  location: location
  tags: tags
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

resource readToken 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: token
  name: guid(token.id, identity.id, secretsUser)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', secretsUser)
  }
}

resource renderer 'Microsoft.App/containerApps@2025-02-02-preview' = {
  name: '${name}-block-preview'
  location: location
  tags: tags
  dependsOn: [pull, readToken]
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: false
        transport: 'http'
        targetPort: 8080
        allowInsecure: true
      }
      registries: [{ server: registry.properties.loginServer, identity: identity.id }]
      secrets: [
        {
          name: 'block-preview-token'
          keyVaultUrl: '${vault.properties.vaultUri}secrets/${tokenSecretName}'
          identity: identity.id
        }
      ]
      identitySettings: [{ identity: identity.id, lifecycle: 'None' }]
    }
    template: {
      containers: [
        {
          name: 'renderer'
          image: image
          resources: { cpu: json('1'), memory: '2Gi' }
          env: [
            { name: 'GENAI_BLOCK_PREVIEW_TOKEN', secretRef: 'block-preview-token' }
            { name: 'PORT', value: '8080' }
          ]
          probes: [
            {
              type: 'Readiness'
              httpGet: { path: '/health', port: 8080 }
              periodSeconds: 10
            }
          ]
        }
      ]
      scale: { minReplicas: 0, maxReplicas: 2 }
    }
  }
}

output url string = 'http://${renderer.name}'
