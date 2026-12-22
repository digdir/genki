### 2026-12-21: a form for a slice of Kudos

- New schema `KudosSource@v1` on `GET /schemas`: the Kudos source of a dataset pipeline, with labels, help and limits in bokmål and English, and the document types KUDOS lists as options for `types`. It needs `manage-datasets`.
- The refusals of a Kudos source now follow the request's language: an invalid UUID in `documents`, more than 1000 of them, and each reason a saved slice can only be widened. Their paths and status codes are unchanged. The refusal of a slice without a limit now names documents as one too.
- A schema is added and texts change. No stored shape changes, so the release before this one runs beside it during a deploy.
