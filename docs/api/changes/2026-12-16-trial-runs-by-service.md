### 2026-12-16: a draft's trial runs by its service

- `GET /tenants/{tenant}/tasks?origin=playground&service=<id>` now lists the trial runs of the draft of service `<id>`, as `total` counts them. Before, `service` never matched a trial run, so the list was empty.
