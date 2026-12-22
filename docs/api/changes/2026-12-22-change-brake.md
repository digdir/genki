### 2026-12-22: large ingestion runs wait for approval

- A run on the knowledge database that would add, change or delete more than 5 % and more than 50 of its pipeline's documents stops before it writes and is `waiting`, with its counts in `report`. A pipeline's first run is not stopped for its new documents.
- New `POST /tenants/{tenant}/datasets/{dataset}/pipelines/{id}/executions/{execution}/approve`, and the same route under `/operator`, needs `manage-datasets` and a `change-reason`. The run lists its source again and goes on.
- `DELETE .../pipelines/{id}` on a dataset on the knowledge database now also deletes the documents only that pipeline owns, through a run named in the new optional field `execution`. It can answer `409`, and a run from before it can no longer be sent back, unless the deletion of the documents failed or was cancelled and the pipeline is saved again. On other engines it removes only the pipeline, as before.
- Runs have the new optional fields `approvedAt`, `approvedBy` and `removes`.
