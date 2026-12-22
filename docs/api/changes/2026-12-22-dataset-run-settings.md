### 2026-12-22: the advanced settings of a dataset

- New schema `DatasetRunSettings@v1` on `GET /schemas`: `maxDocumentFailures`, `phrases` and `aliases`, with labels, ranges and defaults in bokmål and English. It needs `manage-datasets`.
- Each pipeline in `GET .../datasets/{dataset}/pipelines` gets an optional `settings`: whether a run on the dataset's engine reads `maxDocumentFailures` and `phrases`. On the knowledge database, `phrases` gives the reason it cannot be used, in the request's language.
- Saving a dataset without an alias that a published service names is now refused with `400` at `spec.aliases`.
- A service that names a dataset by an alias can now be published. Before, publishing refused it as an unknown dataset, though a search found it. Removing such a dataset from the catalogue is refused.
- The refusal of an alias another dataset has now comes in bokmål too.
- No stored shape changes, so the release before this one runs beside it during a deploy.
