### 2026-12-09: three answers the description left out

A test now calls every tenant and operator GET with seeded data and fails when an answer has a field or a status its description leaves out. It found three, now described. The 403 `code` on the two access routes, which no call in it reaches, is described with them. The answers themselves do not change.

- `GET /tenants/{tenant}/access/people`: the 403 and 503 problems list their `code` field (`no_platform_right`, `altinn_not_configured`, `altinn_unavailable`) in the new `CodedProblem` schema. Additive.
- `GET /tenants/{tenant}/access/services`: the 403 problem lists its `code` field (`no_platform_right`) the same way. Additive.
- `GET /tenants/{tenant}/tracing/connections` describes the 401 it answers without a credential. Additive.
- `GET /tenants/{tenant}/triggers` describes the 404 it answers a person outside the tenant. Additive.
