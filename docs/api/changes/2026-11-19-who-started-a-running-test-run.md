### 2026-11-19: who started a running test run

- `GET /tenants/{tenant}/services/{id}/eval-runs` gives a run that is running or waiting for scores `startedBy` (`<kind>:<issuer>:<subject>`), `startedByName` when genki knows it, and `startedByYou: true` when the caller started it and so may cancel it with `use-services` (see [work.md](../work.md#rights)). Only starters of the caller's own tenant are shown.
