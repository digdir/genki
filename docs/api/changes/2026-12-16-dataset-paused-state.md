### 2026-12-16: a paused dataset, and whether a pipeline would run

- `GET /tenants/{tenant}/datasets`, `GET /tenants/{tenant}/datasets/{dataset}` and `GET /operator/datasets` can now give a dataset the `state` `paused`: every pipeline that fills it is turned off (`enabled` is `false`).
- `GET /tenants/{tenant}/datasets/{dataset}/pipelines`, and the same route under `/operator`, gives each pipeline `availability`: `{ "available": true }`, or `{ "available": false, "reason": "the pipeline is turned off" }` with the reason in the language `Accept-Language` names.
- The public `GET /api/datasets` is unchanged: a paused dataset still has the `status` `configured` there, since its states are the published list in the [frontend contract](../../frontend-contract.md).
- Values and fields are only added. No stored shape changes, so the release before this one runs beside it during a deploy.
