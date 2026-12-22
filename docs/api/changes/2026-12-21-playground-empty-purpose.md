### 2026-12-21: a draft can be tried before its purpose is written

- A playground run (`POST /tenants/{tenant}/playground/runs` and `.../runs/stream`) accepts a service draft with an empty `spec.purpose`, and runs it without one. Before, it answered `422`. A draft with a `purpose-check` guardrail still needs its purpose, and so do publishing and every other draft run.
