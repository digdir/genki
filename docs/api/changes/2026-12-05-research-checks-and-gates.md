### 2026-12-05: research checks and gates

- A test case may carry `expected.research` with `scope`, `gold`, `tempting` and `keyFacts`, on `POST /tenants/{tenant}/test-sets`, `PUT /tenants/{tenant}/test-sets/{id}` and in `GET` answers. A test set without it is read as before.
- `spec.evaluators` takes `research`, without a model. It scores `research.document-precision`, `research.document-recall`, `research.scope-adherence`, `research.key-fact-recall` and `research.delivered`, with kroner and seconds per case in the details of `research.delivered`.
- New built-in gates: `research-document-precision`, `research-document-recall`, `research-scope-adherence`, `research-cell-support`, `research-key-fact-recall` and `research-delivered`.
