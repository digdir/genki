### 2026-11-04: trusted Entra logins create organisation-wide keys

- `POST /tenants/{tenant}/api-keys` answers `201` for an operator who is also one of the organisation's own people, such as a trusted Entra login in the platform organisation ([ADR 0033](../../adr/0033-locked-test-environment.md)), as `POST /tenants/{tenant}/services/{service}/api-keys` already did. It used to answer `403`. An operator acting as an operator in the tenant still gets `403`.
