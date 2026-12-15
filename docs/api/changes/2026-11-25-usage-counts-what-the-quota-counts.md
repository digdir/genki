### 2026-11-25: usage counts what the quota counts

- `GET /tenants/{tenant}/usage` and `GET /tenants/{tenant}/overview` count runs of internal services in their totals for every viewer, as the monthly quota does. Where the viewer does not see internal services, `GET /tenants/{tenant}/usage` sums them under the new `internal` (and `internal` on each day) without naming them; the overview's `usageThisMonth` has them in its totals only. The quota counts neither ingestion nor the AI gateway.
