### 2026-12-06: status, engine and failed documents on the dataset lists

- `GET /operator/datasets` gives each platform dataset the status fields of a tenant's list (`state`, `source`, `documents`, `chunks`, `lastExecution`, `nextRunAt`, `updatedAt`, `owner`, `effectiveResidency`), with `editable: true` and `lastExecution.startedBy`. Other organisations' datasets keep their old shape. Additive.
- `GET /operator/datasets` and `GET /tenants/{tenant}/datasets` add `engine` and `engineTitle` to each dataset, when genki knows the endpoint's engine. Additive.
- `lastExecution.failed` on the dataset lists and a dataset: the documents the last run could not read plus those sent to dead letters, or `null` before the run has a report. Additive.
