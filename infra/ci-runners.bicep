targetScope = 'subscription'

param location string = 'norwayeast'
param name string = 'genki-ci'
param resourceGroupName string = 'rg-genki-ci-runners-noe'
param tags object = { system: 'genki', purpose: 'ci-runners', trial: 'until 2027-01-09' }

@description('Off for the first deploy: the pool, its schedule and the secret read start only once the GitHub credential is in the vault and the image is pushed.')
param poolEnabled bool = false

@description('org: runners registered on the digdir organisation in a runner group limited to digdir/genki. repo: runners registered on digdir/genki only.')
@allowed(['org', 'repo'])
param runnerScope string = 'org'

@description('app: a GitHub App private key in the vault (preferred). pat: a personal access token in the vault.')
@allowed(['app', 'pat'])
param credentialKind string = 'app'
param githubAppId string = ''
param githubAppInstallationId string = ''
param credentialSecretName string = 'github-runner-credential'

param imageTag string = 'stable'
param vmSize string = 'Standard_D4ads_v5'

@minValue(2)
@maxValue(3)
param instanceCount int = 2

@minValue(2)
@maxValue(3)
param runnersPerVm int = 3

@description('Azure requires a key for a Linux VM; the deploy script makes one and throws the private half away, and sshd is off.')
param adminSshPublicKey string

@description('The resource id of genki\'s alerts action group, which the budget notifies.')
param alertsActionGroupId string
param budgetAmount int = 2500
param budgetStartDate string = '2026-12-01'

resource group 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: resourceGroupName
  location: location
  tags: tags
}

module runners 'modules/ci-runners.bicep' = {
  name: 'ci-runners'
  scope: group
  params: {
    name: name
    location: location
    tags: tags
    poolEnabled: poolEnabled
    runnerScope: runnerScope
    credentialKind: credentialKind
    githubAppId: githubAppId
    githubAppInstallationId: githubAppInstallationId
    credentialSecretName: credentialSecretName
    imageTag: imageTag
    vmSize: vmSize
    instanceCount: instanceCount
    runnersPerVm: runnersPerVm
    adminSshPublicKey: adminSshPublicKey
  }
}

module budget 'modules/budget.bicep' = {
  name: 'ci-runners-budget'
  scope: group
  params: {
    name: 'budget-genki-ci-runners'
    amount: budgetAmount
    startDate: budgetStartDate
    actionGroupId: alertsActionGroupId
    notifications: [
      { threshold: 60, type: 'Actual' }
      { threshold: 100, type: 'Actual' }
    ]
  }
}

output resourceGroup string = group.name
output registryServer string = runners.outputs.registryServer
output vaultName string = runners.outputs.vaultName
output pushIdentityClientId string = runners.outputs.pushIdentityClientId
