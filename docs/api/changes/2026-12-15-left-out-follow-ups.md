### 2026-12-15: left-out documents in a batch estimate, and the /v1 400 codes

- `POST /tenants/{tenant}/services/{id}/batch-runs/estimate` with `leftOut` and no `documents` now drops each left-out document after it removes older versions of the same report, and drops those older versions with it. Before, leaving out the newest version let an older one run instead. `found` and `excluded` count none of the documents left out this way.
- The `400` codes the /v1 OpenAPI lists for `POST /v1/chat/completions` now include `invalid_left_out`, which the API already answered.
