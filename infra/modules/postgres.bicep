param name string
param location string
param tags object
param version string
param skuName string
param skuTier string
param storageSizeGB int
@description('The server\'s current disk size in GB, read at deploy time so autogrow never causes a shrink; 0 when the server does not exist yet.')
param currentStorageSizeGB int = 0

@description('The disk\'s performance tier, at least the size\'s own (P10 at 128 GB). Empty sends no tier, so Azure keeps or sets it as before.')
@allowed(['', 'P1', 'P2', 'P3', 'P4', 'P6', 'P10', 'P15', 'P20', 'P30', 'P40', 'P50', 'P60', 'P70', 'P80'])
param performanceTier string = ''
param backupRetentionDays int
param geoRedundantBackup string
param highAvailability string

@description('The databases to create; outputs name the first.')
param databaseNames array
param delegatedSubnetId string
param privateDnsZoneId string
param adminGroupObjectId string
param adminGroupName string

@description('Managed identities that are Entra admins beside the group: { principalId, name }.')
param identityAdmins array = []

@description('The azure.extensions allowlist, comma separated.')
param extensions string = 'VECTOR'

@description('shared_preload_libraries; empty leaves the server default. Static: it takes effect after a restart.')
param sharedPreloadLibraries string = ''

@description('max_connections; 0 leaves it. Azure keeps the first SKU\'s value through a resize. Static: it takes effect after a restart.')
param maxConnections int = 0

@description('ssl_min_protocol_version; empty leaves the current value (Azure\'s default is TLSv1.2), so set TLSv1.2 explicitly to go back.')
@allowed(['', 'TLSv1.2', 'TLSv1.3'])
param sslMinProtocolVersion string = ''

@description('The maintenance window in UTC; the default is Azure\'s own choice of time.')
param maintenanceWindow object = { customWindow: 'Disabled', dayOfWeek: 0, startHour: 0, startMinute: 0 }

var effectiveStorageSizeGB = max(storageSizeGB, currentStorageSizeGB)
var tiers = ['P1', 'P2', 'P3', 'P4', 'P6', 'P10', 'P15', 'P20', 'P30', 'P40', 'P50', 'P60', 'P70', 'P80']
var minTierIndex = effectiveStorageSizeGB > 16384
  ? 13
  : effectiveStorageSizeGB > 8192
    ? 12
    : effectiveStorageSizeGB > 4096
      ? 11
      : effectiveStorageSizeGB > 2048
        ? 10
        : effectiveStorageSizeGB > 1024
          ? 9
          : effectiveStorageSizeGB > 512
            ? 8
            : effectiveStorageSizeGB > 256
              ? 7
              : effectiveStorageSizeGB > 128
                ? 6
                : effectiveStorageSizeGB > 64
                  ? 5
                  : effectiveStorageSizeGB > 32
                    ? 4
                    : 3
var effectivePerformanceTier = empty(performanceTier)
  ? ''
  : tiers[max(indexOf(tiers, performanceTier), minTierIndex)]

resource server 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: name
  location: location
  tags: tags
  sku: { name: skuName, tier: skuTier }
  properties: {
    version: version
    storage: union(
      { storageSizeGB: effectiveStorageSizeGB, autoGrow: 'Enabled' },
      empty(performanceTier) ? {} : { tier: effectivePerformanceTier }
    )
    backup: { backupRetentionDays: backupRetentionDays, geoRedundantBackup: geoRedundantBackup }
    highAvailability: { mode: highAvailability }
    network: {
      delegatedSubnetResourceId: delegatedSubnetId
      privateDnsZoneArmResourceId: privateDnsZoneId
      publicNetworkAccess: 'Disabled'
    }
    authConfig: {
      activeDirectoryAuth: 'Enabled'
      passwordAuth: 'Disabled'
      tenantId: subscription().tenantId
    }
    maintenanceWindow: maintenanceWindow
  }
}

resource extensionsConfig 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: server
  name: 'azure.extensions'
  properties: { value: extensions, source: 'user-override' }
}

resource preload 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = if (!empty(sharedPreloadLibraries)) {
  parent: server
  name: 'shared_preload_libraries'
  properties: { value: sharedPreloadLibraries, source: 'user-override' }
  dependsOn: [extensionsConfig]
}

resource connections 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = if (maxConnections > 0) {
  parent: server
  name: 'max_connections'
  properties: { value: string(maxConnections), source: 'user-override' }
  dependsOn: [extensionsConfig, preload]
}

resource tlsVersion 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = if (!empty(sslMinProtocolVersion)) {
  parent: server
  name: 'ssl_min_protocol_version'
  properties: { value: sslMinProtocolVersion, source: 'user-override' }
  dependsOn: [extensionsConfig, preload, connections]
}

@batchSize(1)
resource databases 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = [for database in databaseNames: {
  parent: server
  name: database
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
  dependsOn: [extensionsConfig, preload, connections, tlsVersion]
}]

resource groupAdmin 'Microsoft.DBforPostgreSQL/flexibleServers/administrators@2024-08-01' = {
  parent: server
  name: adminGroupObjectId
  properties: {
    principalType: 'Group'
    principalName: adminGroupName
    tenantId: subscription().tenantId
  }
  dependsOn: [databases]
}

@batchSize(1)
resource admins 'Microsoft.DBforPostgreSQL/flexibleServers/administrators@2024-08-01' = [for admin in identityAdmins: {
  parent: server
  name: admin.principalId
  properties: {
    principalType: 'ServicePrincipal'
    principalName: admin.name
    tenantId: subscription().tenantId
  }
  dependsOn: [groupAdmin]
}]

output id string = server.id
output name string = server.name
output fqdn string = server.properties.fullyQualifiedDomainName
output databaseName string = databaseNames[0]
