### 2026-12-01: how many people ran a service

- `GET /tenants/{tenant}/usage` adds `people` to each service in `byService`: how many different people ran it in the period, or `null` when fewer than 5. API keys and other systems are not counted.
