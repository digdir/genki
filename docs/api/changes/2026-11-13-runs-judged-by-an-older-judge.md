### 2026-11-13: runs judged by an older judge

- `GET /tenants/{tenant}/services/{id}/eval-runs`, `GET /tenants/{tenant}/eval-runs/{runId}` (the `service` answer only) and `GET /eval-runs/compare` add `staleJudges` when a test-set run was judged by an older version of a platform judge, such as `judge:criteria`, than the one in use now. The field is left out otherwise, and nothing else changes. Capability runs from `GET /tenants/{tenant}/eval-runs` and `GET /eval-runs/{id}` do not carry it.
