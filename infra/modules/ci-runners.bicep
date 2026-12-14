param name string
param location string
param tags object
param poolEnabled bool

@allowed(['org', 'repo'])
param runnerScope string

@allowed(['app', 'pat'])
param credentialKind string
param githubAppId string
param githubAppInstallationId string
param credentialSecretName string
param imageTag string
param vmSize string
param instanceCount int
param runnersPerVm int
param adminSshPublicKey string
param adminUsername string = 'genki'

param addressPrefix string = '10.90.0.0/24'
param runnersSubnetPrefix string = '10.90.0.0/26'

var acrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var acrPush = '8311e382-0749-4cb8-b61a-304f252e45ec'
var secretsUser = '4633458b-17de-408a-b874-0445c86b69e6'
var suffix = uniqueString(resourceGroup().id)

var scaleOutHour = 7
var scaleInHour = 18
var weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
var label = 'genki-pool'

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
    networkAcls: {
      defaultAction: 'Deny'
      bypass: 'None'
      ipRules: [{ value: outboundIp.properties.ipAddress }]
    }
  }
}

resource credential 'Microsoft.KeyVault/vaults/secrets@2024-11-01' existing = if (poolEnabled) {
  parent: vault
  name: credentialSecretName
}

resource readCredential 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (poolEnabled) {
  scope: credential
  name: guid(vault.id, credentialSecretName, identity.id, secretsUser)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', secretsUser)
  }
}

resource firewall 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: '${name}-nsg'
  location: location
  tags: tags
  properties: {
    securityRules: [
      {
        name: 'deny-all-inbound'
        properties: {
          priority: 4096
          direction: 'Inbound'
          access: 'Deny'
          protocol: '*'
          sourceAddressPrefix: '*'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '*'
        }
      }
    ]
  }
}

resource outboundIp 'Microsoft.Network/publicIPAddresses@2024-05-01' = {
  name: '${name}-outbound-ip'
  location: location
  tags: tags
  sku: { name: 'Standard', tier: 'Regional' }
  properties: {
    publicIPAllocationMethod: 'Static'
    publicIPAddressVersion: 'IPv4'
  }
}

resource natGateway 'Microsoft.Network/natGateways@2024-05-01' = {
  name: '${name}-nat'
  location: location
  tags: tags
  sku: { name: 'Standard' }
  properties: {
    publicIpAddresses: [{ id: outboundIp.id }]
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
          defaultOutboundAccess: false
          networkSecurityGroup: { id: firewall.id }
          natGateway: { id: natGateway.id }
        }
      }
    ]
  }
}

var hostSettings = {
  __ACR__: registry.properties.loginServer
  __IMAGE__: '${registry.properties.loginServer}/genki-ci-runner:${imageTag}'
  __CLIENT_ID__: identity.properties.clientId
  __VAULT_URI__: vault.properties.vaultUri
  __SECRET_NAME__: credentialSecretName
  __CREDENTIAL_KIND__: credentialKind
  __APP_ID__: githubAppId
  __INSTALLATION_ID__: githubAppInstallationId
  __RUNNER_SCOPE__: runnerScope
  __LABEL__: label
  __SLOTS__: string(runnersPerVm)
  __VNET__: addressPrefix
}

var cloudInit = reduce(
  items(hostSettings),
  loadTextContent('ci-runner-host.yaml'),
  (text, setting) => replace(text, setting.key, setting.value)
)

resource pool 'Microsoft.Compute/virtualMachineScaleSets@2024-07-01' = if (poolEnabled) {
  name: '${name}-pool'
  location: location
  tags: tags
  dependsOn: [pull, readCredential]
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  sku: { name: vmSize, tier: 'Standard', capacity: 0 }
  properties: {
    orchestrationMode: 'Uniform'
    overprovision: false
    upgradePolicy: { mode: 'Manual' }
    virtualMachineProfile: {
      securityProfile: {
        securityType: 'TrustedLaunch'
        uefiSettings: { secureBootEnabled: true, vTpmEnabled: true }
      }
      storageProfile: {
        imageReference: {
          publisher: 'Canonical'
          offer: 'ubuntu-24_04-lts'
          sku: 'server'
          version: 'latest'
        }
        osDisk: {
          createOption: 'FromImage'
          caching: 'ReadOnly'
          diffDiskSettings: { option: 'Local', placement: 'ResourceDisk' }
          managedDisk: { storageAccountType: 'Standard_LRS' }
        }
      }
      osProfile: {
        computerNamePrefix: 'genkici'
        adminUsername: adminUsername
        customData: base64(cloudInit)
        linuxConfiguration: {
          disablePasswordAuthentication: true
          provisionVMAgent: true
          ssh: { publicKeys: [{ path: '/home/${adminUsername}/.ssh/authorized_keys', keyData: adminSshPublicKey }] }
        }
      }
      networkProfile: {
        networkInterfaceConfigurations: [
          {
            name: 'nic'
            properties: {
              primary: true
              ipConfigurations: [
                {
                  name: 'ip'
                  properties: {
                    subnet: { id: network.properties.subnets[0].id }
                  }
                }
              ]
            }
          }
        ]
      }
    }
  }
}

resource schedule 'Microsoft.Insights/autoscalesettings@2022-10-01' = if (poolEnabled) {
  name: '${name}-pool-weekdays'
  location: location
  tags: tags
  properties: {
    enabled: true
    targetResourceUri: pool.id
    profiles: [
      {
        name: 'weekday-hours'
        capacity: { minimum: string(instanceCount), maximum: string(instanceCount), default: string(instanceCount) }
        rules: []
        recurrence: {
          frequency: 'Week'
          schedule: { timeZone: 'W. Europe Standard Time', days: weekdays, hours: [scaleOutHour], minutes: [0] }
        }
      }
      {
        name: 'off-hours'
        capacity: { minimum: '0', maximum: '0', default: '0' }
        rules: []
        recurrence: {
          frequency: 'Week'
          schedule: { timeZone: 'W. Europe Standard Time', days: weekdays, hours: [scaleInHour], minutes: [0] }
        }
      }
    ]
  }
}

output registryServer string = registry.properties.loginServer
output vaultName string = vault.name
output pushIdentityClientId string = pushIdentity.properties.clientId
