### 2026-11-16: rotating a key keeps it within the person's rights

- `POST /tenants/{tenant}/api-keys/{id}/rotate` answers `403` when the key's own scopes or its policy's scopes need a right the person rotating it lacks, as saving or attaching a policy does. The key stays as it was.
