### 2026-11-19: all documents of a dataset in one list

- `GET /tenants/{tenant}/datasets/{id}/documents` takes `status=all`: the failed documents, then the pending ones, then the indexed ones, paged as one list, with `total` over all three. `filters` and `sort` apply to the indexed documents only, so filters leave out the failed and pending ones. The default is still `indexed` (see [datasets.md](../datasets.md#listing-a-datasets-documents)).
