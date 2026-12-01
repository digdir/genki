// The hostname binder's alerts (docs/runbook.md, "Hostname binder"). Their own module, written with the infrastructure,
// since the deploy's candidate step leaves the binder's job out and is the only deploy.yml step that applies the
// infrastructure (issue 947).
param name string
param tags object
param identityClientId string
param identityPrincipalId string
param actionGroupId string
param mailWrites bool = true

resource writes 'Microsoft.Insights/activityLogAlerts@2023-01-01-preview' = {
  name: '${name}-hostname-binder-writes'
  location: 'global'
  tags: tags
  properties: {
    description: 'The hostname binder wrote to Azure: a binding, a certificate or a DNS record. Check it against the claims (docs/runbook.md, "Hostname binder").'
    enabled: true
    scopes: [resourceGroup().id]
    condition: {
      allOf: [
        { field: 'category', equals: 'Administrative' }
        {
          anyOf: [
            { field: 'caller', equals: identityClientId }
            { field: 'caller', equals: identityPrincipalId }
          ]
        }
      ]
    }
    actions: { actionGroups: mailWrites ? [{ actionGroupId: actionGroupId }] : [] }
  }
}

resource denied 'Microsoft.Insights/activityLogAlerts@2023-01-01-preview' = {
  name: '${name}-hostname-fence'
  location: 'global'
  tags: tags
  properties: {
    description: 'Azure Policy refused a write in this resource group, such as one outside the assistant host\'s fence (docs/runbook.md, "Hostname binder").'
    enabled: true
    scopes: [resourceGroup().id]
    condition: {
      allOf: [
        { field: 'category', equals: 'Policy' }
        { field: 'operationName', equals: 'Microsoft.Authorization/policies/deny/action' }
      ]
    }
    actions: { actionGroups: [{ actionGroupId: actionGroupId }] }
  }
}
