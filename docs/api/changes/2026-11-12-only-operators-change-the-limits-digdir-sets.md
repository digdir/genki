### 2026-11-12: only operators change the limits Digdir sets

- `PUT` and `DELETE /tenants/{tenant}/settings/{key}`, `PUT /tenants/{tenant}/pins/{key}` and `POST /tenants/{tenant}/import` answer 403 `urn:genai:problem:operator-only-setting` when someone other than an operator sets, removes or pins `usage.monthlyTokens`, `usage.tenantCallsPerMinute`, `assistant.dailyTokens` or `batch.approvalLimitNok` for a tenant. A dry run of `PUT /tenants/{tenant}/settings/{key}` or of the import answers the same 403. Importing a bundle that keeps a limit at its current value is fine.
- `GET /settings` marks these settings with `operatorOnly: true`. Reading the effective value is unchanged.
