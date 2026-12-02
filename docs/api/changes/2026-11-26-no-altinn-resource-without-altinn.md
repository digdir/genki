### 2026-11-26: no Altinn resource without Altinn

- `GET /v1/hosts/{hostname}` answers `login.altinnResource: null`, and `GET /tenants/{tenant}/clients` leaves `oidc.altinnResource` out, when rights come only from Entra groups (no `ALTINN_PDP_URL`), so a login asks for no `authorization_details`.
