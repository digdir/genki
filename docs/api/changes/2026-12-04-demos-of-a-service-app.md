### 2026-12-04: demos of a service's app

- New: a demo's `app` may be `service-app`, with `service` naming a service of the demo settings' `tenant`. Only such a demo names a `service`, and it may not set `exampleData`. `POST /operator/demo-drafts` takes `app` and `service` the same way.
- New: `GET /operator/demos/{id}` and `GET /recorder/recordings/{id}` carry `serviceApp` for such a demo: `{ hostname, origin, environment }` of the active hostname it records on, prod first, or `{ problem, message }`.
- New: `GET /operator/demo-service-apps` (viewers) lists the test organisation's services on their active hostnames, with `signIn` saying whether the recorder may sign in to them here.
- New: `POST /recorder/recordings/{id}/app-session` (the recorder only, audited as `platform.demo.app-session`) answers a one-time sign-in address, valid 60 seconds, on the service's hostname for a running recording.
- New problem types, 409: `urn:genai:problem:demo-tenant-not-set` and `demo-service-not-in-tenant` on `PUT /operator/demos/{id}`, drafts and queueing; `demo-service-not-hosted` and `demo-service-app-sign-in-off` when a recording is queued.
