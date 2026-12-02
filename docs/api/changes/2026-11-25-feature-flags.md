### 2026-11-25: feature flags

- New routes for feature flags ([ADR 0071](../../adr/0071-feature-flags.md)): `GET /me/flags`, `GET /tenants/{tenant}/me/flags`, `PUT /tenants/{tenant}/me/flags/{key}`, `PUT /tenants/{tenant}/flags/{key}`, `GET /operator/flags` and `PUT /operator/flags/{key}` (see [access.md](../access.md#feature-flags)). Nothing existing changes.
