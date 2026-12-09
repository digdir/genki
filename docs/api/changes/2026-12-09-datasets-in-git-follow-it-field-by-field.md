### 2026-12-09: platform datasets in git follow it field by field

- A field an operator sets on a platform dataset from `knowledge.yaml` (`PUT /operator/datasets/{id}`, `PUT /operator/catalog/dataset/{id}`) keeps that value across restarts; every other field takes the value in git at the next start. Before, the first change froze the whole dataset, so later git changes never arrived.
- `GET /operator/definitions/drift` adds `datasets`: each dataset in git with `state` (`in-sync`, `drifted` or `removed`), `published` and, when drifted, `differences` (`field`, `git`, `live`).
