### 2026-12-06: a dataset's conversion counts

- `GET /tenants/{tenant}/datasets/{dataset}/conversions` and `GET /operator/datasets/{dataset}/conversions`: counts per file of a dataset on the knowledge server, its stored conversions per converter, version, settings and derivation, files with only a text layer, short pages, conversions not yet measured and convert dead letters. 404 for another organisation's dataset or one on another engine, 503 when the knowledge server cannot count yet, 504 when counting took too long. New.
