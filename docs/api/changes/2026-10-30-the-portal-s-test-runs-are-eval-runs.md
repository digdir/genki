### 2026-10-30: the portal's test runs are eval runs

- `POST /tenants/{tenant}/services/{id}/eval-runs` starts an eval run. Its `status` is `running`, `waiting-for-scores`, `completed`, `failed` or `interrupted` (was `queued`, `running`, `succeeded`, `failed`), and a draft that cannot run answers `422`.
- `GET /tenants/{tenant}/services/{id}/eval-runs` lists eval runs with `metrics`, `judges` and `incomplete`; runs from before are no longer listed.
- An eval run's `provenance.services` names the service it tested, `<tenant>/<service>@<version>#<config hash>`.
