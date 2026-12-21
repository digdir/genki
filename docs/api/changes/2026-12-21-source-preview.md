### 2026-12-21: read a file source's columns before saving it

- New `POST /tenants/{tenant}/datasets/{dataset}/source-preview`, and the same route under `/operator`, needs `manage-datasets`. It takes `{ "source": { "kind": "parquet", ... }, "rows": 5 }`. The source is a Parquet source as a pipeline names it, and its `mapping` may be left out. The call reads the first file through the same egress guard and byte caps as a run, and reads an upload only from this dataset. It answers with the file's `columns` (name and type), its `rowCount`, the first `rows`, the `missing` columns the mapping names, and the first rows as `documents`. A source that cannot be read gets a 422 that says why; a platform that cannot read it gets a 409.
- New schema `ParquetMapping@v1` on `GET /schemas`, with the mapping's labels in bokmål and English and its limits.
- A route and a schema are added. No stored shape changes, so the release before this one runs beside it during a deploy.
