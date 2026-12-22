### 2026-12-22: try a website or upload source's page fields before saving them

- `POST /tenants/{tenant}/datasets/{dataset}/source-preview`, and the same route under `/operator`, now also takes a `website` or `upload` source with its `meta`, `labels` and `select`, and a `page` to try them on: a web address, or the name of an HTML file uploaded to this dataset. A website may leave `page` out: the first page its sitemap gives is tried. `documents` holds the page with the fields it gives, and `missing` names the ones it does not.
- `SourcePreview` gets an optional `pages`: up to 20 pages a website source reads, or only the page the request named.
- A field named twice across `meta`, `labels` and `select` is now refused at its own path, such as `spec.source.select.celex`, instead of `spec.source`, and the refusals of these fields come in bokmål and English.
- No stored shape changes, so the release before this one runs beside it during a deploy.
