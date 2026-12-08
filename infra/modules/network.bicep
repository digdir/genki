param name string
param location string
param tags object
param addressPrefix string
param appsSubnetPrefix string
param postgresSubnetPrefix string

@description('A subnet for private endpoints; empty for none.')
param endpointsSubnetPrefix string = ''
param postgresServerName string

@description('The NAT gateway every outbound call from the apps subnet leaves through (infra/README.md, "One outbound address").')
param natGatewayName string

@description('The static public IP the NAT gateway sends from: the one address a source can allow. Keep it on undo; a deleted one never comes back.')
param outboundIpName string

// Standard for both: Container Apps does not support the StandardV2 NAT gateway, and a Standard NAT gateway takes only Standard IPs.
resource outboundIp 'Microsoft.Network/publicIPAddresses@2024-05-01' = {
  name: outboundIpName
  location: location
  tags: tags
  sku: { name: 'Standard', tier: 'Regional' }
  properties: {
    publicIPAllocationMethod: 'Static'
    publicIPAddressVersion: 'IPv4'
  }
}

resource natGateway 'Microsoft.Network/natGateways@2024-05-01' = {
  name: natGatewayName
  location: location
  tags: tags
  sku: { name: 'Standard' }
  properties: {
    publicIpAddresses: [{ id: outboundIp.id }]
  }
}

var appsSubnet = {
  name: 'apps'
  properties: {
    addressPrefix: appsSubnetPrefix
    delegations: [{ name: 'apps', properties: { serviceName: 'Microsoft.App/environments' } }]
    natGateway: { id: natGateway.id }
  }
}

var postgresSubnet = {
  name: 'postgres'
  properties: {
    addressPrefix: postgresSubnetPrefix
    delegations: [{ name: 'postgres', properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' } }]
  }
}

var endpointsSubnet = {
  name: 'endpoints'
  properties: { addressPrefix: endpointsSubnetPrefix }
}

resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: name
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: [addressPrefix] }
    subnets: concat([appsSubnet, postgresSubnet], empty(endpointsSubnetPrefix) ? [] : [endpointsSubnet])
  }
}

resource postgresDns 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: '${postgresServerName}.private.postgres.database.azure.com'
  location: 'global'
  tags: tags
}

resource postgresDnsLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: postgresDns
  name: '${name}-link'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: { id: vnet.id }
  }
}

output vnetId string = vnet.id
output appsSubnetId string = vnet.properties.subnets[0].id
output postgresSubnetId string = vnet.properties.subnets[1].id
output endpointsSubnetId string = empty(endpointsSubnetPrefix) ? '' : vnet.properties.subnets[2].id
output postgresDnsZoneId string = postgresDns.id
output outboundIp string = outboundIp.properties.ipAddress
