### 2026-11-25: a hostname may redirect, and claims open hostnames

- `GET /v1/hosts/{hostname}` answers only `{ hostname, redirectTo }` for a hostname claimed as a redirect (ADR 0062), so every other field of the answer is no longer always present. The host sends the browser to the same path on `redirectTo`. A hostname an `active` claim holds is answered like one in `GENAI_HOSTED_HOSTNAMES`.
- New: `GET` and `POST /tenants/{tenant}/clients/{client}/hostnames`, `DELETE /tenants/{tenant}/clients/{client}/hostnames/{hostname}`, `GET /tenants/{tenant}/services/{service}/hostnames` and `POST /tenants/{tenant}/services/{service}/address`, and the binder's `GET /internal/hostnames/work` and `POST /internal/hostnames/{id}/result` (see [frontend.md](frontend.md#addresses-for-a-hosted-service)).
